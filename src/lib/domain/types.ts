/** Row shapes mirror the Postgres columns 1:1 (snake_case) so sync never needs field mapping. */

export type NoteStatus = "active" | "completed";

/** TipTap/ProseMirror JSON document. Kept structural so the editor layer can refine it later. */
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}
export interface DocJson extends DocNode {
  type: "doc";
}

export interface Folder {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  color: string | null;
  emoji: string | null;
  sort_key: string;
  deleted_at: string | null;
  deleted_root_id: string | null;
  created_at: string;
  updated_at: string;
  /** Last server version this device has seen (0 = never synced). */
  version: number;
}

export interface Note {
  id: string;
  user_id: string;
  folder_id: string;
  title: string;
  title_is_custom: boolean;
  content: DocJson;
  content_text: string;
  status: NoteStatus;
  sort_key: string;
  deleted_at: string | null;
  deleted_root_id: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export type VersionReason = "autosave" | "pre_restore" | "conflict" | "pre_import" | "pre_replace";

export interface NoteVersion {
  id: string;
  user_id: string;
  note_id: string;
  title: string;
  content: DocJson;
  content_hash: string;
  reason: VersionReason;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface Template {
  id: string;
  user_id: string;
  name: string;
  category: string;
  content: DocJson;
  is_builtin: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface Attachment {
  id: string;
  user_id: string;
  note_id: string;
  storage_path: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  uploaded_at: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export type SyncEntity =
  | "folders"
  | "notes"
  | "note_versions"
  | "templates"
  | "attachments"
  | "settings";

export type RpcName =
  | "trash_folder"
  | "trash_note"
  | "restore_folder_tree"
  | "restore_note"
  | "purge_trash_root";

/** A pending change waiting to be pushed to Supabase. Ordered by `seq`. */
export type OutboxOp =
  | {
      seq?: number;
      kind: "upsert";
      entity: SyncEntity;
      entity_id: string;
      patch: Record<string, unknown>;
      /** Server version the patch was based on; null for brand-new rows. */
      base_version: number | null;
      created_at: string;
      attempts: number;
      in_flight: 0 | 1;
    }
  | {
      seq?: number;
      kind: "rpc";
      fn: RpcName;
      entity_id: string;
      args: Record<string, unknown>;
      created_at: string;
      attempts: number;
      in_flight: 0 | 1;
    };

export interface MetaRow {
  key: string;
  value: unknown;
}

export const DEFAULT_NOTE_TITLE = "Untitled Note";
export const EMPTY_DOC: DocJson = { type: "doc", content: [] };
export const TRASH_RETENTION_DAYS = 120;
export const VERSION_RETENTION_DAYS = 180;
