import { afterEach, describe, expect, it } from "vitest";
import { FakeRemote } from "@/test/fakeRemote";
import type { DocJson, Note } from "@/lib/domain/types";
import { deleteLocalDb, openLocalDb } from "@/lib/local/db";
import { Repo } from "@/lib/local/repo";
import { SyncEngine } from "./engine";

const doc = (...texts: string[]): DocJson => ({
  type: "doc",
  content: texts.map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })),
});

const USER = "user-1";
const created: ReturnType<typeof openLocalDb>[] = [];
let run = 0;

function device(remote: FakeRemote, slot: string) {
  const db = openLocalDb(USER, `-${++run}-${slot}`);
  created.push(db);
  const state = { online: true };
  let ids = 0;
  const repo = new Repo(db, USER, { newId: () => `${slot}-${++ids}`, now: () => new Date(remote.clock) });
  const engine = new SyncEngine(repo, remote, { online: () => state.online, tickMs: 0 });
  return { db, repo, engine, state };
}

afterEach(async () => {
  while (created.length) {
    const db = created.pop()!;
    db.close();
    await deleteLocalDb(db.name.replace("notepad:", ""));
  }
});

describe("push", () => {
  it("sends creates and edits to the cloud and clears the outbox", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const folder = await a.repo.createFolder({ name: "Tasks", emoji: "✅" });
    const note = await a.repo.createNote(folder.id);
    await a.repo.updateNoteContent(note.id, doc("Renew insurance"));
    await a.engine.syncNow();

    expect(remote.get("folders", folder.id)).toMatchObject({ name: "Tasks", emoji: "✅", version: 1 });
    expect(remote.get("notes", note.id)).toMatchObject({ title: "Renew insurance", content_text: "Renew insurance", status: "active" });
    expect(await a.db.outbox.count()).toBe(0);
    expect((await a.repo.getNote(note.id))?.version).toBe(1);
    expect(a.engine.getStatus()).toMatchObject({ phase: "synced", pending: 0, error: null });
    expect(a.engine.getStatus().lastSyncedAt).not.toBeNull();
  });

  it("keeps working offline, keeps every change, and catches up when the connection returns", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const folder = await a.repo.createFolder({ name: "Tasks" });
    await a.engine.syncNow();

    a.state.online = false;
    const note = await a.repo.createNote(folder.id);
    await a.repo.updateNoteContent(note.id, doc("Written on the train"));
    await a.repo.setNoteStatus(note.id, "completed");
    await a.engine.syncNow();
    expect(a.engine.getStatus().phase).toBe("offline");
    expect(await a.db.outbox.count()).toBe(1);
    expect(remote.get("notes", note.id)).toBeUndefined();

    a.state.online = true;
    await a.engine.syncNow();
    expect(remote.get("notes", note.id)).toMatchObject({ content_text: "Written on the train", status: "completed" });
    expect(a.engine.getStatus().phase).toBe("synced");
  });

  it("treats a dropped connection as retryable and loses nothing", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const f = await a.repo.createFolder({ name: "F" });
    const n1 = await a.repo.createNote(f.id);
    const n2 = await a.repo.createNote(f.id);
    remote.failAfter = 1; // the folder goes through, then the connection drops
    await a.engine.syncNow();
    expect(a.engine.getStatus().phase).toBe("offline");
    expect(remote.get("folders", f.id)).toBeDefined();
    expect(remote.get("notes", n1.id)).toBeUndefined();
    expect(await a.db.outbox.count()).toBe(2);
    expect(await a.db.outbox.where("in_flight").equals(1).count()).toBe(0);

    remote.failAfter = null;
    await a.engine.syncNow();
    expect(remote.all("notes").map((r) => r.id).sort()).toEqual([n1.id, n2.id].sort());
    expect(await a.db.outbox.count()).toBe(0);
  });

  it("recovers from a crash in the middle of a push by safely re-sending", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const f = await a.repo.createFolder({ name: "F" });
    // Simulate: the request reached the server, then the app was killed before the op was cleared.
    await remote.upsertRow("folders", (await a.db.outbox.toArray())[0]!.kind === "upsert"
      ? ((await a.db.outbox.toArray())[0] as { patch: Record<string, unknown> }).patch : {});
    await a.db.outbox.toCollection().modify({ in_flight: 1 });
    await a.engine.start();
    a.engine.stop();
    await a.engine.syncNow();
    expect(remote.all("folders")).toHaveLength(1);
    expect(remote.get("folders", f.id)).toBeDefined();
    expect(await a.db.outbox.count()).toBe(0);
  });

  it("stops on a refusal, keeps the change, and reports it instead of dropping it", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    await a.repo.createFolder({ name: "F" });
    remote.rejectWith = { code: "23514", message: "check constraint violated" };
    await a.engine.syncNow();
    expect(a.engine.getStatus()).toMatchObject({ phase: "failed", error: "check constraint violated", needsAuth: false });
    expect(await a.db.outbox.count()).toBe(1);
    await a.engine.retryNow();
    expect(a.engine.getStatus().phase).toBe("synced");
    expect(remote.all("folders")).toHaveLength(1);
  });

  it("asks the user to sign in again when the session has expired", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    await a.repo.createFolder({ name: "F" });
    remote.authExpired = true;
    await a.engine.syncNow();
    expect(a.engine.getStatus()).toMatchObject({ phase: "failed", needsAuth: true });
    expect(await a.db.outbox.count()).toBe(1);
    remote.authExpired = false;
    await a.engine.retryNow();
    expect(a.engine.getStatus()).toMatchObject({ phase: "synced", needsAuth: false });
  });

  it("removes storage files before purging rows, and retries if that fails", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.engine.syncNow();
    const path = `${USER}/${n.id}/att1`;
    remote.storage.add(path);
    await a.db.attachments.add({ id: "att1", user_id: USER, note_id: n.id, storage_path: path, filename: "a.pdf", mime_type: "application/pdf", size_bytes: 5, uploaded_at: "", created_at: "", updated_at: "", version: 1 });
    await a.repo.trashFolder(f.id);
    await a.repo.purgeTrashRoot(f.id);
    remote.failAfter = 1; // trash_folder succeeds, storage removal fails
    await a.engine.syncNow();
    expect(remote.storage.has(path)).toBe(true);
    expect(remote.get("folders", f.id)).toBeDefined(); // rows untouched until files are gone
    remote.failAfter = null;
    await a.engine.syncNow();
    expect(remote.storage.has(path)).toBe(false);
    expect(remote.get("folders", f.id)).toBeUndefined();
    expect(remote.get("notes", n.id)).toBeUndefined();
  });
});

describe("two devices", () => {
  it("shows one device's folders and notes on the other", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "Projects", color: "#FF9500" });
    const sub = await a.repo.createFolder({ name: "Website", parent_id: f.id });
    const n = await a.repo.createNote(sub.id);
    await a.repo.updateNoteContent(n.id, doc("Design ideas"));
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(await b.repo.getFolder(sub.id)).toMatchObject({ parent_id: f.id, name: "Website" });
    expect(await b.repo.getNote(n.id)).toMatchObject({ title: "Design ideas", folder_id: sub.id, version: 1 });
    expect(await b.repo.counts()).toEqual({ active: 1, completed: 0, folders: 2 });
  });

  it("propagates later edits, trash and restore", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.engine.syncNow();
    await b.engine.syncNow();

    await b.repo.updateNoteContent(n.id, doc("edited on B"));
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect((await a.repo.getNote(n.id))?.content_text).toBe("edited on B");

    await a.repo.trashNote(n.id);
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(await b.repo.listNotes(f.id)).toHaveLength(0);
    expect((await b.repo.trashEntries()).map((e) => e.id)).toEqual([n.id]);

    await b.repo.restoreNote(n.id);
    await b.engine.syncNow();
    await a.engine.syncNow();
    expect((await a.repo.listNotes(f.id)).map((x) => x.id)).toEqual([n.id]);
  });

  it("propagates a whole trashed folder tree and its exact restoration", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    const sub = await a.repo.createFolder({ name: "Sub", parent_id: f.id });
    const n = await a.repo.createNote(sub.id);
    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.repo.trashFolder(f.id);
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect((await b.repo.trashEntries()).map((e) => e.id)).toEqual([f.id]);
    expect((await b.repo.getNote(n.id))?.deleted_root_id).toBe(f.id);
    await a.repo.restoreFolderTree(f.id);
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect((await b.repo.getFolder(sub.id))?.parent_id).toBe(f.id);
    expect((await b.repo.listNotes(sub.id)).map((x) => x.id)).toEqual([n.id]);
  });

  it("applies a permanent deletion on the other device", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.repo.trashFolder(f.id);
    await a.repo.purgeTrashRoot(f.id);
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(await b.repo.getFolder(f.id)).toBeUndefined();
    expect(await b.repo.getNote(n.id)).toBeUndefined();
  });

  it("merges different fields edited on both devices instead of picking a winner", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.repo.updateNoteContent(n.id, doc("Shared text"));
    await a.engine.syncNow();
    await b.engine.syncNow();

    b.state.online = false;
    await b.repo.setNoteStatus(n.id, "completed"); // B, offline
    await a.repo.setNoteTitle(n.id, "Renamed on A"); // A
    await a.engine.syncNow();
    b.state.online = true;
    await b.engine.syncNow();
    await a.engine.syncNow();

    for (const d of [a, b]) {
      expect(await d.repo.getNote(n.id)).toMatchObject({ title: "Renamed on A", status: "completed", content_text: "Shared text" });
    }
    expect(remote.get("notes", n.id)).toMatchObject({ title: "Renamed on A", status: "completed" });
    expect(remote.all("notes")).toHaveLength(1);
  });

  it("never overwrites an unsent local edit with stale cloud data", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.engine.syncNow();
    a.state.online = false;
    await a.repo.updateNoteContent(n.id, doc("my unsent words"));
    a.state.online = true;
    // A pull happens before the push can (e.g. a hint arrives first): simulate by pulling directly.
    await a.engine.syncNow();
    expect((await a.repo.getNote(n.id))?.content_text).toBe("my unsent words");
    expect(remote.get("notes", n.id)?.content_text).toBe("my unsent words");
  });

  it("keeps both versions when the same note's text was edited on two devices", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.repo.updateNoteContent(n.id, doc("Original"));
    await a.engine.syncNow();
    await b.engine.syncNow();

    b.state.online = false;
    await b.repo.updateNoteContent(n.id, doc("Original", "B's addition"));
    await a.repo.updateNoteContent(n.id, doc("Original", "A's addition"));
    await a.engine.syncNow();
    b.state.online = true;
    await b.engine.syncNow();
    await a.engine.syncNow();

    // The note itself holds the version that reached the cloud first.
    expect(remote.get("notes", n.id)?.content_text).toBe("Original\nA's addition");
    // The other device's text survives as its own note, in the same folder, on both devices.
    for (const d of [a, b]) {
      const notes = await d.repo.listNotes(f.id);
      expect(notes).toHaveLength(2);
      const copy = notes.find((x: Note) => x.id !== n.id)!;
      expect(copy.title.endsWith("(conflicted copy)")).toBe(true);
      expect(copy.content_text).toBe("Original\nB's addition");
      expect(notes.find((x: Note) => x.id === n.id)?.content_text).toBe("Original\nA's addition");
    }
    expect(b.engine.getStatus().conflicts).toBe(1);
    await b.engine.acknowledgeConflicts();
    expect(b.engine.getStatus().conflicts).toBe(0);
  });

  it("still applies non-text changes (status, folder) made on the losing side of a text conflict", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    const n = await a.repo.createNote(f.id);
    await a.repo.updateNoteContent(n.id, doc("Original"));
    await a.engine.syncNow();
    await b.engine.syncNow();
    b.state.online = false;
    await b.repo.updateNoteContent(n.id, doc("B text"));
    await b.repo.setNoteStatus(n.id, "completed");
    await a.repo.updateNoteContent(n.id, doc("A text"));
    await a.engine.syncNow();
    b.state.online = true;
    await b.engine.syncNow();
    expect(remote.get("notes", n.id)).toMatchObject({ content_text: "A text", status: "completed" });
  });

  it("is safe to pull repeatedly (overlap re-reads do not regress or duplicate anything)", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const b = device(remote, "B");
    const f = await a.repo.createFolder({ name: "F" });
    await a.repo.createNote(f.id);
    await a.engine.syncNow();
    for (let i = 0; i < 3; i++) await b.engine.syncNow();
    expect(await b.db.folders.count()).toBe(1);
    expect(await b.db.notes.count()).toBe(1);
    expect(await b.db.outbox.count()).toBe(0);
  });
});

describe("status", () => {
  it("reports pending changes and the saving state right after a local write", async () => {
    const remote = new FakeRemote();
    const a = device(remote, "A");
    const seen: string[] = [];
    a.engine.subscribe((s) => seen.push(s.phase));
    await a.repo.createFolder({ name: "F" });
    a.engine.notifyLocalChange();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toContain("saving");
    expect(a.engine.getStatus().pending).toBe(1);
    await a.engine.syncNow();
    expect(seen.at(-1)).toBe("synced");
  });
});
