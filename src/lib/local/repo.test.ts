import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocJson, OutboxOp } from "@/lib/domain/types";
import { LocalStorageFullError, deleteLocalDb, openLocalDb } from "./db";
import { DomainError, Repo } from "./repo";

const DAY = 86_400_000;
const open: string[] = [];
const dbs: ReturnType<typeof openLocalDb>[] = [];
let counter = 0;

function setup() {
  const userId = `user-${++counter}-${Math.random().toString(36).slice(2)}`;
  open.push(userId);
  const db = openLocalDb(userId);
  dbs.push(db);
  let t = Date.parse("2026-12-21T10:00:00Z");
  let ids = 0;
  const repo = new Repo(db, userId, { now: () => new Date(t), newId: () => `id-${++ids}` });
  return { db, repo, userId, advance: (ms: number) => { t += ms; } };
}

afterEach(async () => {
  while (dbs.length) (dbs.pop() as ReturnType<typeof openLocalDb>).close();
  while (open.length) await deleteLocalDb(open.pop() as string);
});

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]): DocJson => ({ type: "doc", content: texts.map(p) });
const upserts = (ops: OutboxOp[]) => ops.filter((o) => o.kind === "upsert");

describe("folders", () => {
  it("creates nested folders in order, with colour and emoji", async () => {
    const { repo } = setup();
    const tasks = await repo.createFolder({ name: "Tasks", emoji: "✅", color: "#34C759" });
    const projects = await repo.createFolder({ name: "Projects" });
    const site = await repo.createFolder({ name: "Personal Website", parent_id: projects.id });
    const research = await repo.createFolder({ name: "Research", parent_id: site.id });
    expect((await repo.listChildFolders(null)).map((f) => f.name)).toEqual(["Tasks", "Projects"]);
    expect((await repo.listChildFolders(projects.id)).map((f) => f.name)).toEqual(["Personal Website"]);
    expect(research.parent_id).toBe(site.id);
    expect(tasks.emoji).toBe("✅");
    expect(tasks.color).toBe("#34C759");
  });

  it("validates names, colours and emoji", async () => {
    const { repo } = setup();
    await expect(repo.createFolder({ name: "   " })).rejects.toThrow(DomainError);
    await expect(repo.createFolder({ name: "x".repeat(201) })).rejects.toThrow(DomainError);
    await expect(repo.createFolder({ name: "a", color: "red" })).rejects.toThrow(DomainError);
    await expect(repo.createFolder({ name: "a", emoji: "ab" })).rejects.toThrow(DomainError);
    await expect(repo.createFolder({ name: "a", emoji: "🙂🙂" })).rejects.toThrow(DomainError);
    const family = await repo.createFolder({ name: "Family", emoji: "👨‍👩‍👧" });
    expect(family.emoji).toBe("👨‍👩‍👧");
  });

  it("renames and restyles, merging unsent changes into one queued op", async () => {
    const { repo, db } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    await repo.updateFolder(f.id, { name: "To do" });
    await repo.updateFolder(f.id, { color: "#FF9500", emoji: "📝" });
    const stored = await repo.getFolder(f.id);
    expect(stored).toMatchObject({ name: "To do", color: "#FF9500", emoji: "📝" });
    const ops = await db.outbox.toArray();
    expect(ops).toHaveLength(1);
    expect(upserts(ops)[0]).toMatchObject({ entity: "folders", base_version: null, patch: { name: "To do", color: "#FF9500", emoji: "📝" } });
  });

  it("prevents cycles when moving folders", async () => {
    const { repo } = setup();
    const a = await repo.createFolder({ name: "A" });
    const b = await repo.createFolder({ name: "B", parent_id: a.id });
    const c = await repo.createFolder({ name: "C", parent_id: b.id });
    await expect(repo.moveFolder(a.id, a.id)).rejects.toMatchObject({ code: "cycle" });
    await expect(repo.moveFolder(a.id, b.id)).rejects.toMatchObject({ code: "cycle" });
    await expect(repo.moveFolder(a.id, c.id)).rejects.toMatchObject({ code: "cycle" });
    expect((await repo.getFolder(a.id))?.parent_id).toBeNull();
    await repo.moveFolder(c.id, null);
    expect((await repo.getFolder(c.id))?.parent_id).toBeNull();
  });

  it("reorders siblings and moves a folder with its contents", async () => {
    const { repo } = setup();
    const [a, b, c] = [await repo.createFolder({ name: "A" }), await repo.createFolder({ name: "B" }), await repo.createFolder({ name: "C" })];
    await repo.moveFolder(c.id, null, 0);
    expect((await repo.listChildFolders(null)).map((f) => f.name)).toEqual(["C", "A", "B"]);
    const note = await repo.createNote(a.id);
    await repo.moveFolder(a.id, b.id);
    expect((await repo.getFolder(a.id))?.parent_id).toBe(b.id);
    expect((await repo.getNote(note.id))?.folder_id).toBe(a.id);
  });

  it("refuses to create inside a trashed folder", async () => {
    const { repo } = setup();
    const f = await repo.createFolder({ name: "Gone" });
    await repo.trashFolder(f.id);
    await expect(repo.createFolder({ name: "child", parent_id: f.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(repo.createNote(f.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("notes", () => {
  it("starts as an active Untitled Note and suggests a title from the first line", async () => {
    const { repo } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const n = await repo.createNote(f.id);
    expect(n).toMatchObject({ title: "Untitled Note", status: "active", title_is_custom: false });
    const saved = await repo.updateNoteContent(n.id, doc("Renew insurance", "call agent"));
    expect(saved.title).toBe("Renew insurance");
    const later = await repo.updateNoteContent(n.id, doc("Renew car insurance", "call agent"));
    expect(later.title).toBe("Renew car insurance");
    const emptied = await repo.updateNoteContent(n.id, doc());
    expect(emptied.title).toBe("Untitled Note");
  });

  it("never overwrites a manually chosen title, and clearing it restores suggestions", async () => {
    const { repo } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const n = await repo.createNote(f.id);
    await repo.updateNoteContent(n.id, doc("First line"));
    const custom = await repo.setNoteTitle(n.id, "My own title");
    expect(custom).toMatchObject({ title: "My own title", title_is_custom: true });
    const after = await repo.updateNoteContent(n.id, doc("A different first line"));
    expect(after.title).toBe("My own title");
    const cleared = await repo.setNoteTitle(n.id, "  ");
    expect(cleared).toMatchObject({ title: "A different first line", title_is_custom: false });
  });

  it("keeps creation time fixed while modification time moves", async () => {
    const { repo, advance } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const n = await repo.createNote(f.id);
    advance(5 * 60_000);
    const saved = await repo.updateNoteContent(n.id, doc("x"));
    expect(saved.created_at).toBe(n.created_at);
    expect(saved.updated_at > n.updated_at).toBe(true);
  });

  it("does nothing when the content is unchanged", async () => {
    const { repo, db } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const n = await repo.createNote(f.id);
    await repo.updateNoteContent(n.id, doc("same"));
    const before = await db.outbox.toArray();
    await repo.updateNoteContent(n.id, doc("same"));
    expect(await db.outbox.toArray()).toEqual(before);
  });

  it("toggles Active/Completed without moving the note, and counts come from the records", async () => {
    const { repo } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const a = await repo.createNote(f.id);
    const b = await repo.createNote(f.id);
    await repo.createNote(f.id);
    expect(await repo.counts()).toEqual({ active: 3, completed: 0, folders: 1 });
    const done = await repo.setNoteStatus(a.id, "completed");
    expect(done.folder_id).toBe(f.id);
    await repo.updateNoteContent(a.id, doc("still editable"));
    expect((await repo.getNote(a.id))?.content_text).toBe("still editable");
    expect(await repo.counts()).toEqual({ active: 2, completed: 1, folders: 1 });
    await repo.setNoteStatus(a.id, "active");
    await repo.trashNote(b.id);
    expect(await repo.counts()).toEqual({ active: 2, completed: 0, folders: 1 });
  });

  it("reorders within a folder and moves between folders", async () => {
    const { repo } = setup();
    const f1 = await repo.createFolder({ name: "One" });
    const f2 = await repo.createFolder({ name: "Two" });
    const [a, b, c] = [await repo.createNote(f1.id), await repo.createNote(f1.id), await repo.createNote(f1.id)];
    await repo.moveNote(c.id, f1.id, 0);
    expect((await repo.listNotes(f1.id)).map((n) => n.id)).toEqual([c.id, a.id, b.id]);
    await repo.moveNote(a.id, f2.id);
    expect((await repo.listNotes(f1.id)).map((n) => n.id)).toEqual([c.id, b.id]);
    expect((await repo.listNotes(f2.id)).map((n) => n.id)).toEqual([a.id]);
  });

  it("lists recently updated notes newest first", async () => {
    const { repo, advance } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const a = await repo.createNote(f.id);
    advance(1000);
    const b = await repo.createNote(f.id);
    advance(1000);
    await repo.updateNoteContent(a.id, doc("touched"));
    expect((await repo.recentNotes()).map((n) => n.id)).toEqual([a.id, b.id]);
  });
});

describe("trash and restore", () => {
  it("trashes a note, keeps it recoverable for 120 days, and restores it exactly", async () => {
    const { repo, advance } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const n = await repo.createNote(f.id);
    await repo.updateNoteContent(n.id, doc("Keep me"));
    await repo.setNoteStatus(n.id, "completed");
    const before = (await repo.getNote(n.id))!;
    advance(DAY);
    await repo.trashNote(n.id);
    expect(await repo.listNotes(f.id)).toHaveLength(0);
    const [entry] = await repo.trashEntries();
    expect(entry).toMatchObject({ kind: "note", id: n.id, name: "Keep me" });
    expect(new Date(entry!.expires_at).getTime() - new Date(entry!.deleted_at).getTime()).toBe(120 * DAY);
    await repo.restoreNote(n.id);
    const after = (await repo.getNote(n.id))!;
    expect(after).toMatchObject({ folder_id: f.id, status: "completed", content: before.content, created_at: before.created_at, sort_key: before.sort_key, deleted_at: null });
    expect(await repo.trashEntries()).toHaveLength(0);
  });

  it("trashes a whole folder tree and restores the original hierarchy and ordering", async () => {
    const { repo } = setup();
    const projects = await repo.createFolder({ name: "Projects" });
    const site = await repo.createFolder({ name: "Personal Website", parent_id: projects.id });
    const research = await repo.createFolder({ name: "Research", parent_id: site.id });
    const n1 = await repo.createNote(site.id);
    const n2 = await repo.createNote(research.id);
    const snapshot = [await repo.getFolder(site.id), await repo.getFolder(research.id), await repo.getNote(n1.id), await repo.getNote(n2.id)];
    await repo.trashFolder(site.id);
    expect(await repo.listChildFolders(projects.id)).toHaveLength(0);
    const entries = await repo.trashEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "folder", id: site.id });
    expect((await repo.getFolder(research.id))?.parent_id).toBe(site.id);
    const res = await repo.restoreFolderTree(site.id);
    expect(res.movedToRecovered).toBe(false);
    expect([await repo.getFolder(site.id), await repo.getFolder(research.id), await repo.getNote(n1.id), await repo.getNote(n2.id)]).toEqual(snapshot);
  });

  it("restores under Recovered when the original parent is itself in the Trash, without losing anything", async () => {
    const { repo } = setup();
    const parent = await repo.createFolder({ name: "Parent" });
    const child = await repo.createFolder({ name: "Child", parent_id: parent.id });
    const note = await repo.createNote(child.id);
    await repo.trashFolder(child.id);
    await repo.trashFolder(parent.id);
    expect((await repo.trashEntries()).map((e) => e.id).sort()).toEqual([child.id, parent.id].sort());
    const res = await repo.restoreFolderTree(child.id);
    expect(res.movedToRecovered).toBe(true);
    const restored = (await repo.getFolder(child.id))!;
    const recovered = (await repo.getFolder(restored.parent_id!))!;
    expect(recovered.name).toBe("Recovered");
    expect(recovered.parent_id).toBeNull();
    expect((await repo.getNote(note.id))?.deleted_at).toBeNull();
  });

  it("restores a single note from a trashed folder into Recovered and reuses that folder", async () => {
    const { repo } = setup();
    const f = await repo.createFolder({ name: "Doomed" });
    const a = await repo.createNote(f.id);
    const b = await repo.createNote(f.id);
    await repo.trashFolder(f.id);
    expect((await repo.restoreNote(a.id)).movedToRecovered).toBe(true);
    expect((await repo.restoreNote(b.id)).movedToRecovered).toBe(true);
    const folderA = (await repo.getNote(a.id))!.folder_id;
    expect(folderA).toBe((await repo.getNote(b.id))!.folder_id);
    expect((await repo.getFolder(folderA))?.name).toBe("Recovered");
    expect((await repo.listChildFolders(null)).filter((x) => x.name === "Recovered")).toHaveLength(1);
  });

  it("a note trashed earlier keeps its own, earlier clock when its folder is trashed later", async () => {
    const { repo, advance } = setup();
    const f = await repo.createFolder({ name: "F" });
    const n = await repo.createNote(f.id);
    await repo.trashNote(n.id);
    const first = (await repo.getNote(n.id))!.deleted_at;
    advance(30 * DAY);
    await repo.trashFolder(f.id);
    expect((await repo.getNote(n.id))!.deleted_at).toBe(first);
    expect((await repo.getNote(n.id))!.deleted_root_id).toBe(n.id);
    expect((await repo.trashEntries()).map((e) => e.id).sort()).toEqual([f.id, n.id].sort());
  });

  it("permanently deletes a tree with its versions, attachments and pending changes", async () => {
    const { repo, db, userId } = setup();
    const f = await repo.createFolder({ name: "F" });
    const sub = await repo.createFolder({ name: "Sub", parent_id: f.id });
    const n = await repo.createNote(sub.id);
    const keep = await repo.createFolder({ name: "Keep" });
    await db.note_versions.add({ id: "v1", user_id: userId, note_id: n.id, title: "t", content: doc("x"), content_hash: "h", reason: "autosave", meta: {}, created_at: new Date().toISOString() });
    await db.attachments.add({ id: "att1", user_id: userId, note_id: n.id, storage_path: `${userId}/${n.id}/att1`, filename: "a.pdf", mime_type: "application/pdf", size_bytes: 10, uploaded_at: "", created_at: "", updated_at: "", version: 1 });
    await db.blobs.add({ id: "att1", blob: new Blob(["x"]), size: 1, last_used: 0 });
    await repo.trashFolder(f.id);
    const { attachmentPaths } = await repo.purgeTrashRoot(f.id);
    expect(attachmentPaths).toEqual([`${userId}/${n.id}/att1`]);
    expect(await db.folders.get(f.id)).toBeUndefined();
    expect(await db.folders.get(sub.id)).toBeUndefined();
    expect(await db.notes.get(n.id)).toBeUndefined();
    expect(await db.note_versions.count()).toBe(0);
    expect(await db.attachments.count()).toBe(0);
    expect(await db.blobs.count()).toBe(0);
    expect(await db.folders.get(keep.id)).toBeDefined();
    const ops = await db.outbox.toArray();
    expect(ops.every((o) => o.entity_id === keep.id || (o.kind === "rpc" && (o.fn === "trash_folder" || o.fn === "purge_trash_root")))).toBe(true);
    expect(ops.filter((o) => o.kind === "rpc").map((o) => (o.kind === "rpc" ? o.fn : ""))).toEqual(["trash_folder", "purge_trash_root"]);
    expect(ops.find((o) => o.kind === "rpc" && o.fn === "purge_trash_root")).toMatchObject({ args: { p_root: f.id } });
  });

  it("refuses to purge something that isn't a Trash entry", async () => {
    const { repo } = setup();
    const f = await repo.createFolder({ name: "Live" });
    await expect(repo.purgeTrashRoot(f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await repo.getFolder(f.id)).toBeDefined();
  });
});

describe("outbox ordering", () => {
  it("keeps creates, edits and trash calls in the order they happened", async () => {
    const { repo, db } = setup();
    const f = await repo.createFolder({ name: "F" });
    const n = await repo.createNote(f.id);
    await repo.updateNoteContent(n.id, doc("hello"));
    await repo.trashNote(n.id);
    await repo.restoreNote(n.id);
    const ops = await db.outbox.orderBy("seq").toArray();
    expect(ops.map((o) => (o.kind === "rpc" ? o.fn : `${o.entity}:${o.entity_id === f.id ? "folder" : "note"}`))).toEqual([
      "folders:folder", "notes:note", "trash_note", "restore_note",
    ]);
    // the edit was merged into the still-unsent create, so the first push already has the final text
    expect(upserts(ops)[1]).toMatchObject({ patch: { content_text: "hello", title: "hello" } });
  });

  it("does not merge into an op that is already being pushed", async () => {
    const { repo, db } = setup();
    const f = await repo.createFolder({ name: "F" });
    const [op] = await db.outbox.toArray();
    await db.outbox.update(op!.seq!, { in_flight: 1 });
    await repo.updateFolder(f.id, { name: "Renamed" });
    expect(await db.outbox.count()).toBe(2);
  });
});

describe("local persistence", () => {
  it("keeps data after the database is closed and reopened (simulated app restart)", async () => {
    const { repo, db, userId } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const n = await repo.createNote(f.id);
    await repo.updateNoteContent(n.id, doc("Written offline"));
    db.close();
    const reopenedDb = openLocalDb(userId);
    dbs.push(reopenedDb);
    const reopened = new Repo(reopenedDb, userId);
    expect((await reopened.getNote(n.id))?.content_text).toBe("Written offline");
    expect(await reopened.pendingChangeCount()).toBe(2);
  });

  it("keeps accounts separate", async () => {
    const a = setup();
    const b = setup();
    await a.repo.createFolder({ name: "Only A" });
    expect(await b.repo.listChildFolders(null)).toHaveLength(0);
  });

  it("reports a full device as a visible, typed error and leaves nothing half-written", async () => {
    const { repo, db } = setup();
    const f = await repo.createFolder({ name: "Tasks" });
    const quota = Object.assign(new Error("full"), { name: "QuotaExceededError" });
    const spy = vi.spyOn(db.notes, "add").mockRejectedValueOnce(quota);
    await expect(repo.createNote(f.id)).rejects.toBeInstanceOf(LocalStorageFullError);
    spy.mockRestore();
    expect(await db.notes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(1); // only the folder create
  });
});
