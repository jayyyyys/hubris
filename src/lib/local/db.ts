import Dexie, { type Table } from "dexie";
import type {
  Attachment, Folder, MetaRow, Note, NoteVersion, OutboxOp, Template,
} from "@/lib/domain/types";

export interface BlobRow {
  id: string; // attachment id
  blob: Blob;
  size: number;
  last_used: number;
}

/**
 * The device's source of truth. One database per account so signing in as someone else
 * can never expose or mix data. The UI only ever reads and writes here; the sync engine
 * moves changes between this database and Supabase.
 */
export class NotepadDB extends Dexie {
  folders!: Table<Folder, string>;
  notes!: Table<Note, string>;
  note_versions!: Table<NoteVersion, string>;
  templates!: Table<Template, string>;
  attachments!: Table<Attachment, string>;
  blobs!: Table<BlobRow, string>;
  outbox!: Table<OutboxOp, number>;
  meta!: Table<MetaRow, string>;

  /** `slot` separates several simulated devices of one account in tests; leave empty in the app. */
  constructor(userId: string, slot = "") {
    super(`notepad:${userId}${slot}`);
    this.version(1).stores({
      folders: "id, parent_id, deleted_root_id, deleted_at",
      notes: "id, folder_id, status, deleted_root_id, deleted_at, updated_at",
      note_versions: "id, note_id, created_at",
      templates: "id, category",
      attachments: "id, note_id",
      blobs: "id, last_used",
      outbox: "++seq, entity_id, in_flight",
      meta: "key",
    });
  }
}

export function openLocalDb(userId: string, slot = ""): NotepadDB {
  return new NotepadDB(userId, slot);
}

export async function deleteLocalDb(userId: string): Promise<void> {
  await Dexie.delete(`notepad:${userId}`);
}

export class LocalStorageFullError extends Error {
  constructor() {
    super("This device is out of storage space, so changes can't be saved locally.");
    this.name = "LocalStorageFullError";
  }
}

export function isQuotaError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === "QuotaExceededError") return true;
  const inner = (e as { inner?: unknown }).inner;
  return inner instanceof Error && inner.name === "QuotaExceededError";
}
