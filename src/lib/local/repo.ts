import { compareKeys, keyForIndex } from "@/lib/domain/ordering";
import { deriveTitle, docToPlainText } from "@/lib/domain/titles";
import {
  DEFAULT_NOTE_TITLE, EMPTY_DOC, TRASH_RETENTION_DAYS,
  type DocJson, type Folder, type Note, type NoteStatus, type SyncEntity,
} from "@/lib/domain/types";
import { LocalStorageFullError, isQuotaError, type NotepadDB } from "./db";

export type DomainErrorCode = "not_found" | "validation" | "cycle" | "state";

export class DomainError extends Error {
  constructor(readonly code: DomainErrorCode, message: string) {
    super(message);
    this.name = "DomainError";
  }
}

export interface RepoDeps {
  now?: () => Date;
  newId?: () => string;
  /** Called after every successful local write (the sync engine uses it to schedule a push). */
  onWrite?: () => void;
}

export interface TrashEntry {
  kind: "folder" | "note";
  id: string;
  name: string;
  deleted_at: string;
  expires_at: string;
}

export const RECOVERED_FOLDER_NAME = "Recovered";
const DAY_MS = 86_400_000;

function graphemeCount(s: string): number {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    let n = 0;
    for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)) n++;
    return n;
  }
  return [...s].length;
}

/**
 * All reads and writes the UI performs. Every mutation updates IndexedDB and appends to the
 * outbox in a single local transaction, so a change is never "saved but not queued".
 * Trash/restore/purge mirror the server functions in the migration exactly.
 */
export class Repo {
  private readonly nowFn: () => Date;
  private readonly newId: () => string;
  private readonly onWrite: (() => void) | undefined;

  constructor(readonly db: NotepadDB, readonly userId: string, deps: RepoDeps = {}) {
    this.onWrite = deps.onWrite;
    this.nowFn = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
  }

  private iso(): string {
    return this.nowFn().toISOString();
  }

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    const d = this.db;
    try {
      const result = await d.transaction(
        "rw",
        [d.folders, d.notes, d.note_versions, d.attachments, d.blobs, d.outbox, d.meta],
        fn,
      );
      this.onWrite?.();
      return result;
    } catch (e) {
      if (isQuotaError(e)) throw new LocalStorageFullError();
      throw e;
    }
  }

  /** Queue a row change. Consecutive unsent changes to the same row are merged into one op. */
  private async enqueueUpsert(
    entity: SyncEntity, id: string, patch: Record<string, unknown>, baseVersion: number | null,
  ): Promise<void> {
    const last = await this.db.outbox.where("entity_id").equals(id).last();
    if (last && last.kind === "upsert" && last.entity === entity && last.in_flight === 0) {
      await this.db.outbox.put({ ...last, patch: { ...last.patch, ...patch } });
      return;
    }
    await this.db.outbox.add({
      kind: "upsert", entity, entity_id: id, patch, base_version: baseVersion,
      created_at: this.iso(), attempts: 0, in_flight: 0,
    });
  }

  private async enqueueRpc(
    fn: "trash_folder" | "trash_note" | "restore_folder_tree" | "restore_note" | "purge_trash_root",
    id: string, args: Record<string, unknown>,
  ): Promise<void> {
    await this.db.outbox.add({
      kind: "rpc", fn, entity_id: id, args, created_at: this.iso(), attempts: 0, in_flight: 0,
    });
  }

  // ---------------------------------------------------------------- reads

  getFolder(id: string): Promise<Folder | undefined> {
    return this.db.folders.get(id);
  }

  getNote(id: string): Promise<Note | undefined> {
    return this.db.notes.get(id);
  }

  async listChildFolders(parentId: string | null): Promise<Folder[]> {
    const rows = await this.db.folders.filter((f) => f.parent_id === parentId && !f.deleted_at).toArray();
    return rows.sort(compareKeys);
  }

  async listAllFolders(): Promise<Folder[]> {
    return this.db.folders.filter((f) => !f.deleted_at).toArray();
  }

  async listNotes(folderId: string): Promise<Note[]> {
    const rows = await this.db.notes.where("folder_id").equals(folderId).filter((n) => !n.deleted_at).toArray();
    return rows.sort(compareKeys);
  }

  /** Dashboard figures, always derived from the stored records. */
  async counts(): Promise<{ active: number; completed: number; folders: number }> {
    let active = 0;
    let completed = 0;
    await this.db.notes.filter((n) => !n.deleted_at).each((n) => {
      if (n.status === "completed") completed++;
      else active++;
    });
    const folders = await this.db.folders.filter((f) => !f.deleted_at).count();
    return { active, completed, folders };
  }

  async recentNotes(limit = 10): Promise<Note[]> {
    const rows = await this.db.notes.filter((n) => !n.deleted_at).toArray();
    return rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0)).slice(0, limit);
  }

  async trashEntries(): Promise<TrashEntry[]> {
    const folders = await this.db.folders.filter((f) => !!f.deleted_root_id && f.deleted_root_id === f.id).toArray();
    const notes = await this.db.notes.filter((n) => !!n.deleted_root_id && n.deleted_root_id === n.id).toArray();
    const expires = (deletedAt: string) => new Date(new Date(deletedAt).getTime() + TRASH_RETENTION_DAYS * DAY_MS).toISOString();
    const entries: TrashEntry[] = [
      ...folders.map((f) => ({ kind: "folder" as const, id: f.id, name: f.name, deleted_at: f.deleted_at as string, expires_at: expires(f.deleted_at as string) })),
      ...notes.map((n) => ({ kind: "note" as const, id: n.id, name: n.title, deleted_at: n.deleted_at as string, expires_at: expires(n.deleted_at as string) })),
    ];
    return entries.sort((a, b) => (a.deleted_at < b.deleted_at ? 1 : -1));
  }

  pendingChangeCount(): Promise<number> {
    return this.db.outbox.count();
  }

  // ---------------------------------------------------------------- folders

  async createFolder(input: {
    name: string; parent_id?: string | null; color?: string | null; emoji?: string | null; id?: string;
  }): Promise<Folder> {
    const name = input.name.trim();
    if (name.length < 1 || name.length > 200) throw new DomainError("validation", "Folder name must be 1–200 characters.");
    const color = input.color ?? null;
    if (color !== null && !/^#[0-9A-Fa-f]{6}$/.test(color)) throw new DomainError("validation", "Colour must be a #RRGGBB value.");
    const emoji = input.emoji?.trim() || null;
    if (emoji !== null && graphemeCount(emoji) !== 1) throw new DomainError("validation", "Use a single emoji as the icon.");
    const parentId = input.parent_id ?? null;

    return this.tx(async () => {
      if (parentId) await this.requireLiveFolder(parentId);
      const siblings = await this.listChildFolders(parentId);
      const now = this.iso();
      const folder: Folder = {
        id: input.id ?? this.newId(), user_id: this.userId, parent_id: parentId, name, color, emoji,
        sort_key: keyForIndex(siblings), deleted_at: null, deleted_root_id: null,
        created_at: now, updated_at: now, version: 0,
      };
      await this.db.folders.add(folder);
      await this.enqueueUpsert("folders", folder.id, {
        id: folder.id, user_id: folder.user_id, parent_id: folder.parent_id, name, color, emoji,
        sort_key: folder.sort_key, created_at: now,
      }, null);
      return folder;
    });
  }

  async updateFolder(id: string, changes: { name?: string; color?: string | null; emoji?: string | null }): Promise<Folder> {
    return this.tx(async () => {
      const folder = await this.requireLiveFolder(id);
      const patch: Record<string, unknown> = {};
      if (changes.name !== undefined) {
        const name = changes.name.trim();
        if (name.length < 1 || name.length > 200) throw new DomainError("validation", "Folder name must be 1–200 characters.");
        patch.name = name;
      }
      if (changes.color !== undefined) {
        if (changes.color !== null && !/^#[0-9A-Fa-f]{6}$/.test(changes.color)) throw new DomainError("validation", "Colour must be a #RRGGBB value.");
        patch.color = changes.color;
      }
      if (changes.emoji !== undefined) {
        const emoji = changes.emoji?.trim() || null;
        if (emoji !== null && graphemeCount(emoji) !== 1) throw new DomainError("validation", "Use a single emoji as the icon.");
        patch.emoji = emoji;
      }
      const next = { ...folder, ...patch, updated_at: this.iso() } as Folder;
      await this.db.folders.put(next);
      await this.enqueueUpsert("folders", id, patch, folder.version);
      return next;
    });
  }

  /** Move to another parent (or the top level) and/or reorder. `index` counts live siblings. */
  async moveFolder(id: string, parentId: string | null, index?: number): Promise<Folder> {
    return this.tx(async () => {
      const folder = await this.requireLiveFolder(id);
      if (parentId) {
        await this.requireLiveFolder(parentId);
        if (parentId === id) throw new DomainError("cycle", "A folder can't be moved into itself.");
        // Walk up from the destination; meeting this folder means it would become its own ancestor.
        let cursor: string | null = parentId;
        while (cursor) {
          const f: Folder | undefined = await this.db.folders.get(cursor);
          if (!f) break;
          if (f.parent_id === id) throw new DomainError("cycle", "A folder can't be moved into one of its own subfolders.");
          cursor = f.parent_id;
        }
      }
      const siblings = (await this.listChildFolders(parentId)).filter((f) => f.id !== id);
      const sort_key = keyForIndex(siblings, index);
      const next: Folder = { ...folder, parent_id: parentId, sort_key, updated_at: this.iso() };
      await this.db.folders.put(next);
      await this.enqueueUpsert("folders", id, { parent_id: parentId, sort_key }, folder.version);
      return next;
    });
  }

  /** Folder, every nested folder and every note inside go to the Trash with hierarchy intact. */
  async trashFolder(id: string): Promise<void> {
    await this.tx(async () => {
      await this.requireLiveFolder(id);
      const now = this.iso();
      const ids: string[] = [];
      const queue = [id];
      while (queue.length) {
        const current = queue.shift() as string;
        ids.push(current);
        const children = await this.db.folders.where("parent_id").equals(current).filter((f) => !f.deleted_at).toArray();
        queue.push(...children.map((c) => c.id));
      }
      for (const fid of ids) {
        await this.db.folders.update(fid, { deleted_at: now, deleted_root_id: id });
        const notes = await this.db.notes.where("folder_id").equals(fid).filter((n) => !n.deleted_at).toArray();
        for (const n of notes) await this.patchNote(n.id, { deleted_at: now, deleted_root_id: id });
      }
      await this.enqueueRpc("trash_folder", id, { p_id: id });
    });
  }

  async restoreFolderTree(root: string): Promise<{ movedToRecovered: boolean }> {
    return this.tx(async () => {
      const folder = await this.db.folders.get(root);
      if (!folder || folder.deleted_root_id !== root) throw new DomainError("not_found", "That folder isn't at the top of a Trash entry.");
      let moved = false;
      if (folder.parent_id) {
        const parent = await this.db.folders.get(folder.parent_id);
        if (parent?.deleted_at) {
          const rec = await this.ensureRecoveredFolder();
          const siblings = (await this.listChildFolders(rec.id)).filter((f) => f.id !== root);
          await this.db.folders.update(root, { parent_id: rec.id, sort_key: keyForIndex(siblings) });
          moved = true;
        }
      }
      const folders = await this.db.folders.where("deleted_root_id").equals(root).toArray();
      for (const f of folders) await this.db.folders.update(f.id, { deleted_at: null, deleted_root_id: null });
      const notes = await this.db.notes.where("deleted_root_id").equals(root).toArray();
      for (const n of notes) await this.patchNote(n.id, { deleted_at: null, deleted_root_id: null });
      await this.enqueueRpc("restore_folder_tree", root, { p_root: root });
      return { movedToRecovered: moved };
    });
  }

  /** Permanently delete a Trash entry. Returns storage paths the sync engine must remove first. */
  async purgeTrashRoot(root: string): Promise<{ attachmentPaths: string[] }> {
    return this.tx(async () => {
      const folders = await this.db.folders.where("deleted_root_id").equals(root).toArray();
      const notes = await this.db.notes.where("deleted_root_id").equals(root).toArray();
      if (!folders.some((f) => f.id === root) && !notes.some((n) => n.id === root)) {
        throw new DomainError("not_found", "That item isn't in the Trash.");
      }
      const noteIds = notes.map((n) => n.id);
      const attachments = await this.db.attachments.where("note_id").anyOf(noteIds).toArray();
      const paths = attachments.map((a) => a.storage_path);
      const doomed = new Set<string>([root, ...folders.map((f) => f.id), ...noteIds, ...attachments.map((a) => a.id)]);
      await this.db.blobs.bulkDelete(attachments.map((a) => a.id));
      await this.db.attachments.bulkDelete(attachments.map((a) => a.id));
      await this.db.note_versions.where("note_id").anyOf(noteIds).delete();
      await this.db.notes.bulkDelete(noteIds);
      await this.db.folders.bulkDelete(folders.map((f) => f.id));
      // Unsent edits to rows that no longer exist are pointless. Server calls (trash, restore) stay
      // queued: the server must see the item enter the Trash before it can be purged.
      await this.db.outbox.filter((op) => op.in_flight === 0 && op.kind === "upsert" && doomed.has(op.entity_id)).delete();
      await this.enqueueRpc("purge_trash_root", root, { p_user: this.userId, p_root: root, _attachment_paths: paths });
      return { attachmentPaths: paths };
    });
  }

  private async ensureRecoveredFolder(): Promise<Folder> {
    const existing = (await this.listChildFolders(null)).find((f) => f.name === RECOVERED_FOLDER_NAME);
    return existing ?? this.createFolder({ name: RECOVERED_FOLDER_NAME });
  }

  private async requireLiveFolder(id: string): Promise<Folder> {
    const f = await this.db.folders.get(id);
    if (!f || f.deleted_at) throw new DomainError("not_found", "That folder doesn't exist or is in the Trash.");
    return f;
  }

  // ---------------------------------------------------------------- notes

  async createNote(folderId: string, opts: { id?: string } = {}): Promise<Note> {
    return this.tx(async () => {
      await this.requireLiveFolder(folderId);
      const siblings = await this.listNotes(folderId);
      const now = this.iso();
      const note: Note = {
        id: opts.id ?? this.newId(), user_id: this.userId, folder_id: folderId,
        title: DEFAULT_NOTE_TITLE, title_is_custom: false, content: EMPTY_DOC, content_text: "",
        status: "active", sort_key: keyForIndex(siblings), deleted_at: null, deleted_root_id: null,
        created_at: now, updated_at: now, version: 0,
      };
      await this.db.notes.add(note);
      await this.enqueueUpsert("notes", note.id, {
        id: note.id, user_id: note.user_id, folder_id: folderId, title: note.title,
        title_is_custom: false, content: note.content, content_text: "", status: "active",
        sort_key: note.sort_key, created_at: now,
      }, null);
      return note;
    });
  }

  /** Save editor content. Suggests a title from the first line unless the user chose one. */
  async updateNoteContent(id: string, doc: DocJson): Promise<Note> {
    return this.tx(async () => {
      const note = await this.requireLiveNote(id);
      if (JSON.stringify(note.content) === JSON.stringify(doc)) return note;
      const content_text = docToPlainText(doc);
      const title = note.title_is_custom ? note.title : deriveTitle(content_text);
      const next: Note = { ...note, content: doc, content_text, title, updated_at: this.iso() };
      await this.db.notes.put(next);
      await this.enqueueUpsert("notes", id, { content: doc, content_text, title }, note.version);
      return next;
    });
  }

  /** A typed title is kept from then on; clearing it hands control back to the first line. */
  async setNoteTitle(id: string, title: string): Promise<Note> {
    return this.tx(async () => {
      const note = await this.requireLiveNote(id);
      const trimmed = title.trim().slice(0, 500);
      const custom = trimmed !== "";
      const nextTitle = custom ? trimmed : deriveTitle(note.content_text);
      const next: Note = { ...note, title: nextTitle, title_is_custom: custom, updated_at: this.iso() };
      await this.db.notes.put(next);
      await this.enqueueUpsert("notes", id, { title: nextTitle, title_is_custom: custom }, note.version);
      return next;
    });
  }

  async setNoteStatus(id: string, status: NoteStatus): Promise<Note> {
    return this.tx(async () => {
      const note = await this.requireLiveNote(id);
      if (note.status === status) return note;
      const next: Note = { ...note, status, updated_at: this.iso() };
      await this.db.notes.put(next);
      await this.enqueueUpsert("notes", id, { status }, note.version);
      return next;
    });
  }

  /** Move to another folder and/or reorder. `index` counts live notes already in the target. */
  async moveNote(id: string, folderId: string, index?: number): Promise<Note> {
    return this.tx(async () => {
      const note = await this.requireLiveNote(id);
      await this.requireLiveFolder(folderId);
      const siblings = (await this.listNotes(folderId)).filter((n) => n.id !== id);
      const sort_key = keyForIndex(siblings, index);
      const next: Note = { ...note, folder_id: folderId, sort_key, updated_at: this.iso() };
      await this.db.notes.put(next);
      await this.enqueueUpsert("notes", id, { folder_id: folderId, sort_key }, note.version);
      return next;
    });
  }

  async trashNote(id: string): Promise<void> {
    await this.tx(async () => {
      await this.requireLiveNote(id);
      await this.patchNote(id, { deleted_at: this.iso(), deleted_root_id: id });
      await this.enqueueRpc("trash_note", id, { p_id: id });
    });
  }

  async restoreNote(id: string): Promise<{ movedToRecovered: boolean }> {
    return this.tx(async () => {
      const note = await this.db.notes.get(id);
      if (!note || !note.deleted_at) throw new DomainError("not_found", "That note isn't in the Trash.");
      const folder = await this.db.folders.get(note.folder_id);
      let moved = false;
      if (!folder || folder.deleted_at) {
        const rec = await this.ensureRecoveredFolder();
        const siblings = await this.listNotes(rec.id);
        await this.patchNote(id, { folder_id: rec.id, sort_key: keyForIndex(siblings) });
        moved = true;
      }
      await this.patchNote(id, { deleted_at: null, deleted_root_id: null });
      await this.enqueueRpc("restore_note", id, { p_id: id });
      return { movedToRecovered: moved };
    });
  }

  /** get + put instead of Dexie's update(): its UpdateSpec type recurses on the document tree. */
  private async patchNote(id: string, patch: Partial<Note>): Promise<void> {
    const current = await this.db.notes.get(id);
    if (current) await this.db.notes.put({ ...current, ...patch });
  }

  /**
   * Keep a copy of a note's text as its own note, right after the original. Used when the same note
   * was edited on two devices, so neither version is lost.
   */
  async saveConflictedCopy(original: Note): Promise<Note> {
    return this.tx(async () => {
      const siblings = (await this.listNotes(original.folder_id)).filter((n) => n.id !== original.id);
      const at = (await this.listNotes(original.folder_id)).findIndex((n) => n.id === original.id);
      const now = this.iso();
      const copy: Note = {
        ...original, id: this.newId(), title: `${original.title} (conflicted copy)`.slice(0, 500), title_is_custom: true,
        sort_key: keyForIndex(siblings, at < 0 ? undefined : at + 1), deleted_at: null, deleted_root_id: null,
        created_at: now, updated_at: now, version: 0,
      };
      await this.db.notes.add(copy);
      await this.enqueueUpsert("notes", copy.id, {
        id: copy.id, user_id: copy.user_id, folder_id: copy.folder_id, title: copy.title, title_is_custom: true,
        content: copy.content, content_text: copy.content_text, status: copy.status, sort_key: copy.sort_key, created_at: now,
      }, null);
      return copy;
    });
  }

  private async requireLiveNote(id: string): Promise<Note> {
    const n = await this.db.notes.get(id);
    if (!n || n.deleted_at) throw new DomainError("not_found", "That note doesn't exist or is in the Trash.");
    return n;
  }
}
