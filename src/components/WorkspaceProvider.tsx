"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { openLocalDb } from "@/lib/local/db";
import { Repo } from "@/lib/local/repo";
import { requestPersistentStorage } from "@/lib/local/storage";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase/client";
import { SyncEngine } from "@/lib/sync/engine";
import { SupabaseRemote } from "@/lib/sync/supabaseRemote";
import type { SyncStatus } from "@/lib/sync/types";

interface WorkspaceValue {
  repo: Repo;
  engine: SyncEngine | null;
  userId: string;
  email: string | null;
  offlineOnly: boolean;
  sync: SyncStatus;
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

const OFFLINE_ONLY_STATUS: SyncStatus = {
  phase: "offline", pending: 0, lastSyncedAt: null, error: null, needsAuth: true, conflicts: 0,
};

/**
 * Opens this account's local database and (when signed in to the cloud) starts syncing it.
 * Everything below this provider reads and writes locally; sync runs alongside.
 */
export function WorkspaceProvider(props: { userId: string; email: string | null; offlineOnly: boolean; children: ReactNode }) {
  const { userId, email, offlineOnly, children } = props;
  const [core, setCore] = useState<{ repo: Repo; engine: SyncEngine | null } | null>(null);
  const [sync, setSync] = useState<SyncStatus>(OFFLINE_ONLY_STATUS);

  useEffect(() => {
    const db = openLocalDb(userId);
    let engine: SyncEngine | null = null;
    const repo = new Repo(db, userId, { onWrite: () => engine?.notifyLocalChange() });
    let unsubscribe: (() => void) | null = null;
    if (!offlineOnly && isSupabaseConfigured) {
      engine = new SyncEngine(repo, new SupabaseRemote(getSupabase(), userId));
      unsubscribe = engine.subscribe(setSync);
      void engine.start();
    } else {
      setSync(OFFLINE_ONLY_STATUS);
    }
    void requestPersistentStorage();
    setCore({ repo, engine });
    return () => {
      unsubscribe?.();
      engine?.stop();
      db.close();
      setCore(null);
    };
  }, [userId, offlineOnly]);

  if (!core) return <main className="grid min-h-dvh place-items-center text-ink-soft" aria-busy="true">Opening…</main>;
  return (
    <WorkspaceContext.Provider value={{ ...core, userId, email, offlineOnly, sync }}>{children}</WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  return ctx;
}
