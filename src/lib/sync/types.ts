import type { RpcName, SyncEntity } from "@/lib/domain/types";

/** A row as it travels to and from the server (snake_case, identical to the Postgres columns). */
export type SyncRow = { id: string; version?: number } & Record<string, unknown>;

export type SyncErrorKind =
  /** Couldn't reach the server. Safe to retry later; nothing was lost. */
  | "network"
  /** The session is missing or expired. The user needs to sign in again. */
  | "auth"
  /** The server understood and refused (validation, constraint). Retrying won't help by itself. */
  | "rejected";

export class SyncError extends Error {
  constructor(readonly kind: SyncErrorKind, message: string, readonly code: string = "") {
    super(message);
    this.name = "SyncError";
  }
}

export interface ServerStamp {
  version: number;
  updated_at: string;
}

export type UpdateResult = ({ result: "ok" } & ServerStamp) | { result: "stale" } | { result: "missing" };

export type TombstoneEntity = "folders" | "notes" | "templates" | "attachments";
export interface Tombstone {
  entity: TombstoneEntity;
  entity_id: string;
  change_seq: number;
}

export const PULL_ENTITIES: SyncEntity[] = ["folders", "notes", "templates", "attachments", "note_versions"];

/** Everything the engine needs from the cloud. The Supabase adapter and the test fake implement it. */
export interface SyncRemote {
  /** Create a row, or idempotently re-send one that may already exist. */
  upsertRow(entity: SyncEntity, row: Record<string, unknown>): Promise<ServerStamp>;
  /** Patch a row. With `ifVersion`, only applies if the server row is still at that version. */
  updateRow(entity: SyncEntity, id: string, patch: Record<string, unknown>, opts: { ifVersion?: number }): Promise<UpdateResult>;
  fetchRow(entity: SyncEntity, id: string): Promise<SyncRow | null>;
  rpc(fn: RpcName, args: Record<string, unknown>): Promise<void>;
  removeStorage(paths: string[]): Promise<void>;
  /** Rows with change_seq greater than `after`, oldest first. Each row carries `change_seq`. */
  pull(entity: SyncEntity, after: number, limit: number): Promise<(SyncRow & { change_seq: number })[]>;
  pullTombstones(after: number, limit: number): Promise<Tombstone[]>;
  /** Optional push notifications that something changed elsewhere. Returns an unsubscribe. */
  subscribe?(onHint: () => void): () => void;
}

export type SyncPhase = "idle" | "saving" | "syncing" | "synced" | "offline" | "failed";

export interface SyncStatus {
  phase: SyncPhase;
  pending: number;
  lastSyncedAt: string | null;
  error: string | null;
  needsAuth: boolean;
  /** Content conflicts resolved by keeping both versions, not yet acknowledged by the user. */
  conflicts: number;
}
