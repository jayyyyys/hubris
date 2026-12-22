import type { Table } from "dexie";
import { keyForIndex } from "@/lib/domain/ordering";
import type { Note, OutboxOp, SyncEntity } from "@/lib/domain/types";
import type { NotepadDB } from "@/lib/local/db";
import type { Repo } from "@/lib/local/repo";
import {
  PULL_ENTITIES, SyncError,
  type SyncRemote, type SyncRow, type SyncStatus, type Tombstone, type TombstoneEntity,
} from "./types";

/** Re-read this many sequence numbers behind the cursor: commits can land out of order. */
const PULL_OVERLAP = 50;
const PAGE = 500;
/** Fields that make up a note's text. If these changed on both devices we keep both versions. */
const CONTENT_KEYS = ["content", "content_text", "title", "title_is_custom"];

export interface EngineOptions {
  online?: () => boolean;
  debounceMs?: number;
  /** Background safety-net interval while the app is open. 0 disables timers (tests). */
  tickMs?: number;
}

type Upsert = Extract<OutboxOp, { kind: "upsert" }>;
type Listener = (s: SyncStatus) => void;

/**
 * Moves changes between the local database and the cloud.
 *
 *  - Push sends the outbox oldest-first and stops at the first failure, so order is preserved
 *    and nothing is skipped or dropped.
 *  - Pull applies server rows newer than what this device has seen. Pending local edits are
 *    never overwritten by stale data: metadata merges field by field, and if the text of a note
 *    was edited on both devices both versions are kept (the other copy becomes a separate note).
 *  - Everything is idempotent, so a crash or lost connection mid-sync is simply retried.
 */
export class SyncEngine {
  private status: SyncStatus = { phase: "idle", pending: 0, lastSyncedAt: null, error: null, needsAuth: false, conflicts: 0 };
  private listeners = new Set<Listener>();
  private running: Promise<void> | null = null;
  private rerun = false;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private teardown: (() => void)[] = [];
  private readonly online: () => boolean;
  private readonly debounceMs: number;
  private readonly tickMs: number;

  constructor(private readonly repo: Repo, private readonly remote: SyncRemote, opts: EngineOptions = {}) {
    this.online = opts.online ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine));
    this.debounceMs = opts.debounceMs ?? 500;
    this.tickMs = opts.tickMs ?? 30_000;
  }

  private get db(): NotepadDB {
    return this.repo.db;
  }

  // ------------------------------------------------------------ public API

  getStatus(): SyncStatus {
    return this.status;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  /** Begin automatic syncing: now, on local changes, on reconnect, on return to the app, and via hints. */
  async start(): Promise<void> {
    await this.db.outbox.where("in_flight").equals(1).modify({ in_flight: 0 }); // crash recovery
    await this.refreshStatus({});
    if (typeof window !== "undefined") {
      const trigger = () => void this.syncNow();
      const onVisible = () => { if (document.visibilityState === "visible") trigger(); };
      const onOffline = () => void this.refreshStatus({ phase: "offline" });
      window.addEventListener("online", trigger);
      window.addEventListener("offline", onOffline);
      window.addEventListener("pageshow", trigger);
      window.addEventListener("focus", trigger);
      document.addEventListener("visibilitychange", onVisible);
      this.teardown.push(() => {
        window.removeEventListener("online", trigger);
        window.removeEventListener("offline", onOffline);
        window.removeEventListener("pageshow", trigger);
        window.removeEventListener("focus", trigger);
        document.removeEventListener("visibilitychange", onVisible);
      });
    }
    if (this.remote.subscribe) this.teardown.push(this.remote.subscribe(() => void this.syncNow()));
    if (this.tickMs > 0) this.tick = setInterval(() => void this.syncNow(), this.tickMs);
    void this.syncNow();
  }

  stop(): void {
    this.teardown.splice(0).forEach((fn) => fn());
    if (this.tick) clearInterval(this.tick);
    if (this.debounce) clearTimeout(this.debounce);
    if (this.retry) clearTimeout(this.retry);
    this.tick = this.debounce = this.retry = null;
  }

  /** Call after any local write. Shows "saving" immediately and syncs shortly after typing pauses. */
  notifyLocalChange(): void {
    void this.refreshStatus({ phase: this.status.phase === "syncing" ? "syncing" : "saving" });
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.syncNow(), this.debounceMs);
  }

  /** The "Retry" button. */
  retryNow(): Promise<void> {
    this.failures = 0;
    return this.syncNow();
  }

  async acknowledgeConflicts(): Promise<void> {
    await this.db.meta.put({ key: "conflicts", value: 0 });
    await this.refreshStatus({});
  }

  /** Run one full cycle (push then pull). Concurrent calls collapse into one follow-up run. */
  syncNow(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.rerun = false;
        await this.cycle();
      } while (this.rerun && this.status.phase !== "failed" && this.status.phase !== "offline");
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  // ------------------------------------------------------------ one cycle

  private async cycle(): Promise<void> {
    if (!this.online()) {
      await this.refreshStatus({ phase: "offline" });
      return;
    }
    await this.refreshStatus({ phase: "syncing", error: null });
    try {
      await this.push();
      await this.pull();
      if ((await this.db.outbox.count()) > 0) await this.push(); // ops created while reconciling
      const lastSyncedAt = new Date().toISOString();
      await this.db.meta.put({ key: "lastSyncedAt", value: lastSyncedAt });
      this.failures = 0;
      await this.refreshStatus({ phase: "synced", error: null, needsAuth: false, lastSyncedAt });
    } catch (e) {
      await this.db.outbox.where("in_flight").equals(1).modify({ in_flight: 0 });
      const err = e instanceof SyncError ? e : new SyncError("network", e instanceof Error ? e.message : "Sync failed");
      this.failures++;
      if (err.kind === "network") {
        await this.refreshStatus({ phase: "offline", error: err.message });
        this.scheduleRetry();
      } else if (err.kind === "auth") {
        await this.refreshStatus({ phase: "failed", error: "Your session expired. Sign in again to keep syncing.", needsAuth: true });
      } else {
        await this.refreshStatus({ phase: "failed", error: err.message });
      }
    }
  }

  private scheduleRetry(): void {
    if (this.tickMs === 0 || this.retry) return;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures, 5));
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.syncNow();
    }, delay);
  }

  private async refreshStatus(patch: Partial<SyncStatus>): Promise<void> {
    const pending = await this.db.outbox.count();
    const meta = await this.db.meta.bulkGet(["lastSyncedAt", "conflicts"]);
    this.status = {
      ...this.status,
      lastSyncedAt: (meta[0]?.value as string | undefined) ?? this.status.lastSyncedAt,
      conflicts: Number(meta[1]?.value ?? 0),
      pending,
      ...patch,
    };
    this.listeners.forEach((l) => l(this.status));
  }

  // ------------------------------------------------------------ push

  private table(entity: SyncEntity): Table<SyncRow, string> {
    return this.db.table(entity) as unknown as Table<SyncRow, string>;
  }

  private async push(): Promise<void> {
    for (;;) {
      const op = await this.db.outbox.orderBy("seq").first();
      if (!op || op.seq === undefined) return;
      await this.db.outbox.update(op.seq, { in_flight: 1, attempts: op.attempts + 1 });
      await this.pushOp({ ...op, in_flight: 1 });
      await this.db.outbox.delete(op.seq); // only after the server confirmed
      await this.refreshStatus({});
    }
  }

  private async pushOp(op: OutboxOp): Promise<void> {
    if (op.kind === "rpc") {
      if (op.fn === "purge_trash_root") {
        const paths = (op.args._attachment_paths as string[] | undefined) ?? [];
        // Files first: if this fails the rows (and this op) stay, so the next run retries.
        if (paths.length) await this.remote.removeStorage(paths);
        await this.remote.rpc(op.fn, { p_user: op.args.p_user, p_root: op.args.p_root });
        return;
      }
      try {
        await this.remote.rpc(op.fn, op.args);
      } catch (e) {
        // "not found / already in the Trash" means the server is already where we want it.
        if (e instanceof SyncError && e.kind === "rejected" && e.code === "P0002") return;
        throw e;
      }
      return;
    }
    await this.pushUpsert(op);
  }

  private async pushUpsert(op: Upsert): Promise<void> {
    const local = await this.table(op.entity).get(op.entity_id);
    if (op.base_version === null) {
      const stamp = await this.remote.upsertRow(op.entity, op.patch);
      await this.adoptStamp(op.entity, op.entity_id, 0, stamp);
      return;
    }
    if (!local) return; // purged locally since; its purge op handles the server
    const base = local.version ?? 0;
    const guarded = op.entity === "notes" && CONTENT_KEYS.some((k) => k in op.patch);
    const res = await this.remote.updateRow(op.entity, op.entity_id, op.patch, guarded ? { ifVersion: base } : {});
    if (res.result === "ok") {
      await this.adoptStamp(op.entity, op.entity_id, base, res);
    } else if (res.result === "missing") {
      // Permanently deleted elsewhere while we still have it: send the full row again rather than lose it.
      await this.remote.upsertRow(op.entity, this.serverFields(local));
    } else {
      const remoteRow = await this.remote.fetchRow(op.entity, op.entity_id);
      if (!remoteRow) await this.remote.upsertRow(op.entity, this.serverFields(local));
      else await this.resolveNoteConflict(local as unknown as Note, remoteRow);
    }
  }

  /** Record the server's version, but only if nothing else happened in between (else pull reconciles). */
  private async adoptStamp(entity: SyncEntity, id: string, base: number, stamp: { version: number; updated_at: string }): Promise<void> {
    const t = this.table(entity);
    const local = await t.get(id);
    if (!local) return;
    if (stamp.version === base + 1) await t.put({ ...local, version: stamp.version, updated_at: stamp.updated_at });
  }

  private serverFields(row: SyncRow): Record<string, unknown> {
    const { version: _v, updated_at: _u, ...rest } = row;
    return rest;
  }

  // ------------------------------------------------------------ pull

  private async pull(): Promise<void> {
    const cursor = Number((await this.db.meta.get("cursor"))?.value ?? 0);
    const start = Math.max(0, cursor - PULL_OVERLAP);
    let highest = cursor;

    for (const entity of PULL_ENTITIES) {
      let after = start;
      for (;;) {
        const rows = await this.remote.pull(entity, after, PAGE);
        for (const row of rows) {
          await this.applyRemoteRow(entity, row);
          highest = Math.max(highest, row.change_seq);
        }
        if (rows.length < PAGE) break;
        after = rows[rows.length - 1]!.change_seq;
      }
    }
    let after = start;
    for (;;) {
      const stones = await this.remote.pullTombstones(after, PAGE);
      for (const stone of stones) {
        await this.applyTombstone(stone);
        highest = Math.max(highest, stone.change_seq);
      }
      if (stones.length < PAGE) break;
      after = stones[stones.length - 1]!.change_seq;
    }
    if (highest > cursor) await this.db.meta.put({ key: "cursor", value: highest });
  }

  private pendingFor(id: string): Promise<OutboxOp[]> {
    return this.db.outbox.where("entity_id").equals(id).toArray();
  }

  private async applyRemoteRow(entity: SyncEntity, incoming: SyncRow & { change_seq: number }): Promise<void> {
    const { change_seq: _seq, ...remote } = incoming;
    const table = this.table(entity);
    const local = await table.get(remote.id);
    const remoteVersion = typeof remote.version === "number" ? remote.version : 1;

    if (entity === "note_versions") {
      if (!local) await table.put(remote as SyncRow);
      return;
    }
    if (!local) {
      await table.put({ ...remote, version: remoteVersion });
      return;
    }
    const localVersion = local.version ?? 0;
    if (remoteVersion <= localVersion) return; // already up to date (own push, or overlap re-read)

    const pending = (await this.pendingFor(remote.id)).filter((o): o is Upsert => o.kind === "upsert");
    if (pending.length === 0) {
      await table.put({ ...remote, version: remoteVersion });
      return;
    }
    if (entity === "notes") {
      const local_ = local as unknown as Note;
      const editsText = pending.some((o) => CONTENT_KEYS.some((k) => k in o.patch));
      const textDiffers = JSON.stringify(remote.content) !== JSON.stringify(local_.content);
      if (editsText && textDiffers) {
        await this.resolveNoteConflict(local_, remote as SyncRow);
        return;
      }
    }
    // Metadata only: take the server row, then lay our unsent field changes back on top (per-field last write wins).
    const overlay = Object.assign({}, ...pending.map((o) => o.patch)) as Record<string, unknown>;
    await table.put({ ...remote, ...overlay, version: remoteVersion });
  }

  /**
   * Both devices changed the text of the same note. Keep the server's version as the note,
   * keep this device's text as a separate "(conflicted copy)" note, and tell the user.
   */
  private async resolveNoteConflict(local: Note, remote: SyncRow): Promise<void> {
    const pending = (await this.pendingFor(local.id)).filter((o): o is Upsert => o.kind === "upsert");
    await this.repo.saveConflictedCopy(local);
    // Our unsent text edits are now preserved in the copy; drop them from the original.
    for (const op of pending) if (op.seq !== undefined) await this.db.outbox.delete(op.seq);
    const remoteVersion = typeof remote.version === "number" ? remote.version : 1;
    await this.db.notes.put({ ...(remote as unknown as Note), version: remoteVersion });
    // Non-text changes (status, folder, order) still apply on top of the server's note.
    const leftovers: Record<string, unknown> = {};
    for (const op of pending) for (const [k, v] of Object.entries(op.patch)) if (!CONTENT_KEYS.includes(k)) leftovers[k] = v;
    if (Object.keys(leftovers).length) {
      await this.db.notes.put({ ...(remote as unknown as Note), ...leftovers, version: remoteVersion } as Note);
      await this.db.outbox.add({
        kind: "upsert", entity: "notes", entity_id: local.id, patch: leftovers, base_version: remoteVersion,
        created_at: new Date().toISOString(), attempts: 0, in_flight: 0,
      });
    }
    const count = Number((await this.db.meta.get("conflicts"))?.value ?? 0);
    await this.db.meta.put({ key: "conflicts", value: count + 1 });
  }

  private async applyTombstone(stone: Tombstone): Promise<void> {
    const entity: TombstoneEntity = stone.entity;
    const id = stone.entity_id;
    // A permanent deletion made on another device wins over unsent local changes to that item.
    await this.db.outbox.filter((o) => o.in_flight === 0 && o.entity_id === id).delete();
    if (entity === "notes") {
      await this.db.note_versions.where("note_id").equals(id).delete();
      const atts = await this.db.attachments.where("note_id").equals(id).toArray();
      await this.db.blobs.bulkDelete(atts.map((a) => a.id));
      await this.db.attachments.bulkDelete(atts.map((a) => a.id));
    }
    if (entity === "attachments") await this.db.blobs.delete(id);
    await this.table(entity).delete(id);
  }
}

export { keyForIndex };
