"use client";

import { useAuth } from "./AuthProvider";
import { useWorkspace } from "./WorkspaceProvider";

const LABEL = {
  idle: "Ready",
  saving: "Saving locally",
  syncing: "Syncing",
  synced: "Synced",
  offline: "Offline",
  failed: "Sync failed",
} as const;

const DOT = {
  idle: "bg-ink-soft/50",
  saving: "bg-amber-500",
  syncing: "bg-amber-500",
  synced: "bg-emerald-600",
  offline: "bg-ink-soft",
  failed: "bg-danger",
} as const;

/** Small, quiet status. Only the failure states ask for action. */
export function SyncIndicator() {
  const { sync, engine, offlineOnly } = useWorkspace();
  const { requestReauth } = useAuth();
  const label = offlineOnly ? "Offline" : LABEL[sync.phase];
  const waiting = sync.pending > 0 && (sync.phase === "offline" || sync.phase === "failed") ? ` · ${sync.pending} waiting` : "";
  return (
    <div className="flex items-center gap-2 text-[13px] text-ink-soft" role="status" aria-live="polite">
      <span className={`inline-block size-2 rounded-full ${offlineOnly ? DOT.offline : DOT[sync.phase]}`} aria-hidden />
      <span>{label}{waiting}</span>
      {sync.phase === "failed" && !sync.needsAuth && engine && (
        <button type="button" className="link-btn text-[13px]" onClick={() => void engine.retryNow()}>Retry</button>
      )}
      {(sync.needsAuth || offlineOnly) && sync.phase !== "synced" && (
        <button type="button" className="link-btn text-[13px]" onClick={requestReauth}>Sign in</button>
      )}
    </div>
  );
}
