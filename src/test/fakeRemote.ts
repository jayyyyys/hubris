import type { RpcName, SyncEntity } from "@/lib/domain/types";
import {
  SyncError, type ServerStamp, type SyncRemote, type SyncRow, type Tombstone, type TombstoneEntity, type UpdateResult,
} from "@/lib/sync/types";

type Row = Record<string, unknown> & { id: string };

/**
 * An in-memory stand-in for the cloud with the same bookkeeping as the Postgres triggers
 * (version, updated_at, change_seq) plus switches for simulating outages and refusals.
 * The real SQL is verified separately by supabase/tests.
 */
export class FakeRemote implements SyncRemote {
  tables = new Map<SyncEntity, Map<string, Row>>();
  tombstones: (Tombstone & { user: string })[] = [];
  storage = new Set<string>();
  seq = 0;
  clock = Date.parse("2026-12-21T10:00:00Z");
  calls: string[] = [];

  offline = false;
  authExpired = false;
  /** Fail (as a network error) once this many more calls have succeeded. */
  failAfter: number | null = null;
  rejectWith: { code: string; message: string } | null = null;

  constructor(readonly userId = "user-1") {}

  private table(entity: SyncEntity): Map<string, Row> {
    let t = this.tables.get(entity);
    if (!t) this.tables.set(entity, (t = new Map()));
    return t;
  }

  private gate(label: string): void {
    this.calls.push(label);
    if (this.offline) throw new SyncError("network", "Failed to fetch");
    if (this.authExpired) throw new SyncError("auth", "JWT expired", "PGRST301");
    if (this.rejectWith) {
      const r = this.rejectWith;
      this.rejectWith = null;
      throw new SyncError("rejected", r.message, r.code);
    }
    if (this.failAfter !== null) {
      if (this.failAfter <= 0) throw new SyncError("network", "Failed to fetch");
      this.failAfter--;
    }
  }

  private stamp(row: Row): ServerStamp {
    this.clock += 1000;
    row.version = ((row.version as number | undefined) ?? 0) + 1;
    row.updated_at = new Date(this.clock).toISOString();
    row.change_seq = ++this.seq;
    return { version: row.version as number, updated_at: row.updated_at as string };
  }

  get(entity: SyncEntity, id: string): Row | undefined {
    return this.table(entity).get(id);
  }
  all(entity: SyncEntity): Row[] {
    return [...this.table(entity).values()];
  }

  async upsertRow(entity: SyncEntity, row: Record<string, unknown>): Promise<ServerStamp> {
    this.gate(`upsert:${entity}`);
    const id = row.id as string;
    const t = this.table(entity);
    const existing = t.get(id);
    if (entity === "note_versions") {
      if (!existing) t.set(id, { ...(row as Row), change_seq: ++this.seq });
      return { version: 1, updated_at: String(row.created_at ?? "") };
    }
    if (existing) {
      Object.assign(existing, row);
      return this.stamp(existing);
    }
    const created: Row = { deleted_at: null, deleted_root_id: null, ...(row as Row) };
    t.set(id, created);
    return this.stamp(created);
  }

  async updateRow(entity: SyncEntity, id: string, patch: Record<string, unknown>, opts: { ifVersion?: number }): Promise<UpdateResult> {
    this.gate(`update:${entity}`);
    const row = this.table(entity).get(id);
    if (!row) return { result: "missing" };
    if (opts.ifVersion !== undefined && row.version !== opts.ifVersion) return { result: "stale" };
    Object.assign(row, patch);
    return { result: "ok", ...this.stamp(row) };
  }

  async fetchRow(entity: SyncEntity, id: string): Promise<SyncRow | null> {
    this.gate(`fetch:${entity}`);
    const row = this.table(entity).get(id);
    return row ? ({ ...row } as SyncRow) : null;
  }

  async removeStorage(paths: string[]): Promise<void> {
    this.gate("storage.remove");
    for (const p of paths) this.storage.delete(p);
  }

  async rpc(fn: RpcName, args: Record<string, unknown>): Promise<void> {
    this.gate(`rpc:${fn}`);
    const folders = this.table("folders");
    const notes = this.table("notes");
    const now = new Date((this.clock += 1000)).toISOString();
    const mark = (row: Row, deleted: string | null, root: string | null) => {
      row.deleted_at = deleted;
      row.deleted_root_id = root;
      this.stamp(row);
    };
    if (fn === "trash_note") {
      const n = notes.get(args.p_id as string);
      if (!n || n.deleted_at) throw new SyncError("rejected", "note not found or already in the Trash", "P0002");
      mark(n, now, n.id);
    } else if (fn === "trash_folder") {
      const root = folders.get(args.p_id as string);
      if (!root || root.deleted_at) throw new SyncError("rejected", "folder not found or already in the Trash", "P0002");
      const ids = new Set<string>([root.id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const f of folders.values()) if (f.parent_id && ids.has(f.parent_id as string) && !f.deleted_at && !ids.has(f.id)) { ids.add(f.id); grew = true; }
      }
      for (const id of ids) mark(folders.get(id) as Row, now, root.id);
      for (const n of notes.values()) if (ids.has(n.folder_id as string) && !n.deleted_at) mark(n, now, root.id);
    } else if (fn === "restore_folder_tree") {
      const root = args.p_root as string;
      for (const f of folders.values()) if (f.deleted_root_id === root) mark(f, null, null);
      for (const n of notes.values()) if (n.deleted_root_id === root) mark(n, null, null);
    } else if (fn === "restore_note") {
      const n = notes.get(args.p_id as string);
      if (!n || !n.deleted_at) throw new SyncError("rejected", "note not found in the Trash", "P0002");
      mark(n, null, null);
    } else if (fn === "purge_trash_root") {
      const root = args.p_root as string;
      const gone = (entity: TombstoneEntity, row: Row) => {
        this.tombstones.push({ user: this.userId, entity, entity_id: row.id, change_seq: ++this.seq });
      };
      for (const [id, n] of [...notes]) if (n.deleted_root_id === root) { notes.delete(id); gone("notes", n); }
      for (const [id, f] of [...folders]) if (f.deleted_root_id === root) { folders.delete(id); gone("folders", f); }
    }
  }

  async pull(entity: SyncEntity, after: number, limit: number): Promise<(SyncRow & { change_seq: number })[]> {
    this.gate(`pull:${entity}`);
    return this.all(entity)
      .filter((r) => (r.change_seq as number) > after)
      .sort((a, b) => (a.change_seq as number) - (b.change_seq as number))
      .slice(0, limit)
      .map((r) => ({ ...r }) as SyncRow & { change_seq: number });
  }

  async pullTombstones(after: number, limit: number): Promise<Tombstone[]> {
    this.gate("pull:tombstones");
    return this.tombstones.filter((t) => t.change_seq > after).sort((a, b) => a.change_seq - b.change_seq).slice(0, limit)
      .map(({ entity, entity_id, change_seq }) => ({ entity, entity_id, change_seq }));
  }
}
