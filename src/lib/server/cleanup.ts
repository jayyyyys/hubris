import { TRASH_RETENTION_DAYS, VERSION_RETENTION_DAYS } from "@/lib/domain/types";

const DAY_MS = 86_400_000;
const STORAGE_BUCKET = "attachments";
const TOMBSTONE_RETENTION_DAYS = 180;

/** The slice of the Supabase client the cleanup needs (kept narrow so it can be tested). */
export interface CleanupClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  storage: {
    from(bucket: string): {
      remove(paths: string[]): PromiseLike<{ error: { message: string } | null }>;
    };
  };
}

export interface CleanupSummary {
  cutoff: string;
  expiredRoots: number;
  purgedRoots: number;
  storageObjectsRemoved: number;
  failures: { root_id: string; step: string; message: string }[];
  versionsPruned: number;
  tombstonesPruned: number;
}

interface ExpiredRoot {
  user_id: string;
  root_id: string;
  kind: string;
  deleted_at: string;
}

/**
 * Scheduled retention job. Safe to run any number of times:
 *  - expiry is measured from each entry's ORIGINAL deleted_at (never reset by this job);
 *  - storage objects are removed before database rows, so a failure leaves rows (and a retry
 *    on the next run) rather than orphaned files;
 *  - removing an already-removed object is not an error, and purging an absent root deletes nothing.
 */
export async function runCleanup(client: CleanupClient, now: Date = new Date()): Promise<CleanupSummary> {
  const cutoff = new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY_MS);
  const summary: CleanupSummary = {
    cutoff: cutoff.toISOString(), expiredRoots: 0, purgedRoots: 0, storageObjectsRemoved: 0,
    failures: [], versionsPruned: 0, tombstonesPruned: 0,
  };

  const expired = await client.rpc("expired_trash_roots", { p_cutoff: cutoff.toISOString() });
  if (expired.error) throw new Error(`expired_trash_roots failed: ${expired.error.message}`);
  const roots = (expired.data ?? []) as ExpiredRoot[];
  summary.expiredRoots = roots.length;

  for (const root of roots) {
    const paths = await client.rpc("trash_root_attachment_paths", { p_user: root.user_id, p_root: root.root_id });
    if (paths.error) {
      summary.failures.push({ root_id: root.root_id, step: "list_attachments", message: paths.error.message });
      continue;
    }
    const objectPaths = (paths.data ?? []) as string[];
    // Chunked so one huge note can't exceed request limits.
    let storageFailed = false;
    for (let i = 0; i < objectPaths.length; i += 100) {
      const chunk = objectPaths.slice(i, i + 100);
      const removed = await client.storage.from(STORAGE_BUCKET).remove(chunk);
      if (removed.error) {
        summary.failures.push({ root_id: root.root_id, step: "remove_storage", message: removed.error.message });
        storageFailed = true;
        break;
      }
      summary.storageObjectsRemoved += chunk.length;
    }
    if (storageFailed) continue;

    const purged = await client.rpc("purge_trash_root", { p_user: root.user_id, p_root: root.root_id });
    if (purged.error) {
      summary.failures.push({ root_id: root.root_id, step: "purge", message: purged.error.message });
      continue;
    }
    summary.purgedRoots++;
  }

  const versions = await client.rpc("prune_note_versions", {
    p_cutoff: new Date(now.getTime() - VERSION_RETENTION_DAYS * DAY_MS).toISOString(),
  });
  if (versions.error) summary.failures.push({ root_id: "-", step: "prune_versions", message: versions.error.message });
  else summary.versionsPruned = Number(versions.data ?? 0);

  const tombstones = await client.rpc("prune_tombstones", {
    p_cutoff: new Date(now.getTime() - TOMBSTONE_RETENTION_DAYS * DAY_MS).toISOString(),
  });
  if (tombstones.error) summary.failures.push({ root_id: "-", step: "prune_tombstones", message: tombstones.error.message });
  else summary.tombstonesPruned = Number(tombstones.data ?? 0);

  return summary;
}
