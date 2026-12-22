import type { SupabaseClient } from "@supabase/supabase-js";
import type { RpcName, SyncEntity } from "@/lib/domain/types";
import {
  SyncError, type ServerStamp, type SyncRemote, type SyncRow, type Tombstone, type TombstoneEntity, type UpdateResult,
} from "./types";

interface ApiError {
  message?: string;
  code?: string;
  status?: number;
}

/** Sort a failure into "try again later", "sign in again", or "the server said no". */
export function mapError(err: ApiError): SyncError {
  const message = err.message ?? "Unknown error";
  const code = err.code ?? "";
  if (code === "PGRST301" || code === "PGRST303" || err.status === 401 || /jwt/i.test(message)) {
    return new SyncError("auth", message, code);
  }
  // supabase-js reports connectivity problems as errors with no database code.
  if (!code || /failed to fetch|network|load failed|fetch failed|timeout/i.test(message)) {
    return new SyncError("network", message, code);
  }
  if (err.status !== undefined && err.status >= 500) return new SyncError("network", message, code);
  return new SyncError("rejected", message, code);
}

const SYNC_TABLES = ["folders", "notes", "templates", "attachments", "tombstones"] as const;

/** Supabase implementation of the cloud side. Row Level Security scopes every call to the signed-in user. */
export class SupabaseRemote implements SyncRemote {
  constructor(private readonly sb: SupabaseClient, private readonly userId: string) {}

  async upsertRow(entity: SyncEntity, row: Record<string, unknown>): Promise<ServerStamp> {
    if (entity === "note_versions") {
      const { error } = await this.sb.from(entity).upsert(row, { onConflict: "id", ignoreDuplicates: true });
      if (error) throw mapError(error);
      return { version: 1, updated_at: String(row.created_at ?? new Date().toISOString()) };
    }
    const { data, error } = await this.sb.from(entity).upsert(row, { onConflict: "id" }).select("version, updated_at").single();
    if (error) throw mapError(error);
    return { version: data.version as number, updated_at: data.updated_at as string };
  }

  async updateRow(entity: SyncEntity, id: string, patch: Record<string, unknown>, opts: { ifVersion?: number }): Promise<UpdateResult> {
    let query = this.sb.from(entity).update(patch).eq("id", id);
    if (opts.ifVersion !== undefined) query = query.eq("version", opts.ifVersion);
    const { data, error } = await query.select("version, updated_at");
    if (error) throw mapError(error);
    const row = data?.[0];
    if (row) return { result: "ok", version: row.version as number, updated_at: row.updated_at as string };
    if (opts.ifVersion === undefined) return { result: "missing" };
    return (await this.fetchRow(entity, id)) ? { result: "stale" } : { result: "missing" };
  }

  async fetchRow(entity: SyncEntity, id: string): Promise<SyncRow | null> {
    const { data, error } = await this.sb.from(entity).select("*").eq("id", id).maybeSingle();
    if (error) throw mapError(error);
    return (data as SyncRow | null) ?? null;
  }

  async rpc(fn: RpcName, args: Record<string, unknown>): Promise<void> {
    const { error } = await this.sb.rpc(fn, args);
    if (error) throw mapError(error);
  }

  async removeStorage(paths: string[]): Promise<void> {
    const { error } = await this.sb.storage.from("attachments").remove(paths);
    if (error) throw mapError({ message: error.message, status: (error as { status?: number }).status ?? 0, code: "" });
  }

  async pull(entity: SyncEntity, after: number, limit: number): Promise<(SyncRow & { change_seq: number })[]> {
    const { data, error } = await this.sb.from(entity).select("*").gt("change_seq", after)
      .order("change_seq", { ascending: true }).limit(limit);
    if (error) throw mapError(error);
    return (data ?? []) as (SyncRow & { change_seq: number })[];
  }

  async pullTombstones(after: number, limit: number): Promise<Tombstone[]> {
    const { data, error } = await this.sb.from("tombstones").select("entity, entity_id, change_seq")
      .gt("change_seq", after).order("change_seq", { ascending: true }).limit(limit);
    if (error) throw mapError(error);
    return (data ?? []).map((r) => ({
      entity: r.entity as TombstoneEntity, entity_id: r.entity_id as string, change_seq: r.change_seq as number,
    }));
  }

  subscribe(onHint: () => void): () => void {
    const channel = this.sb.channel(`notepad-${this.userId}`);
    for (const table of SYNC_TABLES) {
      channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `user_id=eq.${this.userId}` }, () => onHint());
    }
    channel.subscribe();
    return () => {
      void this.sb.removeChannel(channel);
    };
  }
}
