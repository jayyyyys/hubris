"use client";

import { useEffect, useState, type ReactNode } from "react";
import { requestPersistentStorage, type StorageHealth } from "@/lib/local/storage";
import { useLive } from "@/lib/ui/useLive";
import { useAuth } from "./AuthProvider";
import { useWorkspace } from "./WorkspaceProvider";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-black/5 py-2 text-[15px]">
      <span className="text-ink-soft">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function formatBytes(n: number | null): string {
  if (n === null) return "unknown";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** Account, sync and storage details for this device. */
export function DeviceView() {
  const { repo, engine, email, sync, offlineOnly } = useWorkspace();
  const { signOut } = useAuth();
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useLive(() => repo.pendingChangeCount(), [repo]);

  useEffect(() => {
    void requestPersistentStorage().then(setHealth);
  }, []);

  async function runSaveCheck() {
    setError(null);
    try {
      const stamp = new Date().toISOString();
      await repo.db.meta.put({ key: "save-check", value: stamp });
      const back = await repo.db.meta.get("save-check");
      setCheck(back?.value === stamp ? `Saved and read back at ${new Date(stamp).toLocaleTimeString()}` : "Read-back did not match");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Local save failed");
    }
  }

  async function onSignOut() {
    const n = pending ?? 0;
    const warning = n > 0
      ? `${n} change${n === 1 ? " hasn't" : "s haven't"} synced yet and will be lost if you sign out. Sign out anyway?`
      : "Signing out removes this device's local copy of your notes. They stay in the cloud. Continue?";
    if (window.confirm(warning)) await signOut();
  }

  const storage = !health ? "checking…" : !health.supported ? "not supported" : health.persisted ? "protected from clean-up" : "not guaranteed";
  return (
    <div className="mx-auto h-full w-full max-w-xl overflow-y-auto px-4 py-4">
      <Row label="Account">{email ?? "unknown"}</Row>
      <Row label="Cloud sync">{offlineOnly ? "Signed out of the cloud" : sync.phase === "synced" ? "Up to date" : sync.phase}</Row>
      <Row label="Last synced">{sync.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleString() : "never"}</Row>
      <Row label="Changes waiting to sync">{pending ?? "–"}</Row>
      {sync.error && <Row label="Last problem"><span className="text-danger">{sync.error}</span></Row>}
      <Row label="Storage on this device">{storage}</Row>
      {health?.supported && <Row label="Used">{formatBytes(health.usageBytes)} of {formatBytes(health.quotaBytes)}</Row>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className="btn" onClick={() => void engine?.retryNow()} disabled={!engine}>Sync now</button>
        <button type="button" className="h-11 rounded-full border border-black/20 px-4 hover:bg-black/5" onClick={runSaveCheck}>Check local saving</button>
      </div>
      <p className="m-0 mt-2 min-h-6 text-[14px]" role="status">{check}</p>
      <p className="m-0 min-h-6 text-[14px] text-danger" role="alert">{error}</p>
      <button type="button" className="link-btn mt-6 text-[15px]" onClick={onSignOut}>Sign out</button>
    </div>
  );
}
