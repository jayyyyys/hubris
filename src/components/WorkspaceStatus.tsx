"use client";

import { liveQuery } from "dexie";
import { useEffect, useState, type ReactNode } from "react";
import { openLocalDb } from "@/lib/local/db";
import { Repo } from "@/lib/local/repo";
import { requestPersistentStorage, type StorageHealth } from "@/lib/local/storage";
import { useAuth } from "./AuthProvider";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-[15px]">
      <span className="text-ink-soft">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function formatBytes(n: number | null): string {
  if (n === null) return "unknown";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function useRepo(userId: string): Repo | null {
  const [repo, setRepo] = useState<Repo | null>(null);
  useEffect(() => {
    const db = openLocalDb(userId);
    setRepo(new Repo(db, userId));
    return () => {
      db.close();
    };
  }, [userId]);
  return repo;
}

interface Snapshot {
  active: number;
  completed: number;
  folders: number;
  pending: number;
}

/**
 * Foundation screen: shows the real state of this device's local database so the storage,
 * offline and PWA plumbing can be checked on an actual phone before features are built on it.
 * Every figure is read from IndexedDB; nothing here is sample data.
 */
export function WorkspaceStatus({ userId, email, offlineOnly }: { userId: string; email: string | null; offlineOnly: boolean }) {
  const { signOut } = useAuth();
  const repo = useRepo(userId);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [online, setOnline] = useState(true);
  const [check, setCheck] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  useEffect(() => {
    void requestPersistentStorage().then(setHealth);
  }, []);

  useEffect(() => {
    if (!repo) return;
    const sub = liveQuery(async () => ({ ...(await repo.counts()), pending: await repo.pendingChangeCount() })).subscribe({
      next: setSnap,
      error: (e: unknown) => setError(e instanceof Error ? e.message : "Local database error"),
    });
    return () => sub.unsubscribe();
  }, [repo]);

  async function runSaveCheck() {
    if (!repo) return;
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
    const pending = snap?.pending ?? 0;
    const warning = pending > 0
      ? `${pending} change${pending === 1 ? " hasn't" : "s haven't"} synced yet and will be lost if you sign out. Sign out anyway?`
      : "Signing out removes this device's local copy of your notes. They stay in the cloud. Continue?";
    if (window.confirm(warning)) await signOut();
  }

  const persistedText = !health ? "checking…" : !health.supported ? "not supported" : health.persisted ? "protected" : "not guaranteed";

  return (
    <main className="mx-auto w-[min(100%-1.5rem,28rem)] py-3">
      <div className="paper min-h-[calc(100dvh-1.5rem)]">
        <div className="paper-body">
          <h1 className="m-0 text-[28px] font-bold leading-[56px]">Notepad</h1>
          <Row label="Signed in as">{email ?? "unknown"}</Row>
          <div className="h-[var(--line)]" />
          <Row label="Active notes">{snap ? snap.active : "–"}</Row>
          <Row label="Completed notes">{snap ? snap.completed : "–"}</Row>
          <Row label="Folders">{snap ? snap.folders : "–"}</Row>
          <div className="h-[var(--line)]" />
          <Row label="Connection">{online ? "Online" : "Offline"}</Row>
          <Row label="Changes waiting to sync">{snap ? snap.pending : "–"}</Row>
          <Row label="Cloud sync">{offlineOnly ? "Signed out of the cloud. Sign in to resume" : "Not running yet"}</Row>
          <div className="h-[var(--line)]" />
          <Row label="Device storage">{persistedText}</Row>
          {health?.supported && <Row label="Used">{formatBytes(health.usageBytes)} of {formatBytes(health.quotaBytes)}</Row>}
          <div className="h-[var(--line)]" />
          <div className="flex items-center gap-3">
            <button className="btn" type="button" onClick={runSaveCheck} disabled={!repo}>Check local saving</button>
          </div>
          <p className="m-0 min-h-[calc(var(--line)*2)] text-[15px]" role="status">{check}</p>
          <p className="m-0 min-h-[calc(var(--line)*2)] text-[15px] text-danger" role="alert">{error}</p>
          <button className="link-btn text-[15px]" type="button" onClick={onSignOut}>Sign out</button>
        </div>
      </div>
    </main>
  );
}
