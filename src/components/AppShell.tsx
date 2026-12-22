"use client";

import { Menu, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { loadView, saveView, type Navigate, type View } from "@/lib/ui/nav";
import { useLive } from "@/lib/ui/useLive";
import { DeviceView } from "./DeviceView";
import { FolderEditor, type FolderEditorMode } from "./FolderEditor";
import { FolderWorkspace } from "./FolderWorkspace";
import { HomeView } from "./HomeView";
import { Sidebar } from "./Sidebar";
import { SyncIndicator } from "./SyncIndicator";
import { TrashView } from "./TrashView";
import { useWorkspace } from "./WorkspaceProvider";

/** Sidebar on wide screens; a slide-over drawer on phones so the notepage keeps the whole screen. */
export function AppShell() {
  const { repo, userId, sync, engine } = useWorkspace();
  const [view, setView] = useState<View>({ kind: "home" });
  const [restored, setRestored] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [editor, setEditor] = useState<FolderEditorMode | null>(null);
  const [lastFolderId, setLastFolderId] = useState<string | null>(null);
  const folders = useLive(() => repo.listAllFolders(), [repo]);

  // First launch opens Home; afterwards pick up where the user left off, if that folder still exists.
  useEffect(() => {
    if (restored || !folders) return;
    const saved = loadView(userId);
    if (saved.kind === "folder") {
      if (folders.some((f) => f.id === saved.id)) setView(saved);
      else if (folders.length > 0) setView({ kind: "home" });
      else return; // folders may still be arriving from the first sync
    } else {
      setView(saved);
    }
    setRestored(true);
  }, [folders, restored, userId]);

  const navigate: Navigate = useCallback((next) => {
    setView(next);
    setDrawer(false);
    if (next.kind === "folder") setLastFolderId(next.id);
    saveView(userId, next);
  }, [userId]);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  const current = view.kind === "folder" ? folders?.find((f) => f.id === view.id) : undefined;
  const title = view.kind === "home" ? "Home" : view.kind === "trash" ? "Trash" : view.kind === "device" ? "This device" : (current?.name ?? "");
  const newFolder = () => { setDrawer(false); setEditor({ mode: "create", parentId: null }); };

  return (
    <div className="flex h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] overflow-hidden">
      <aside className="hidden w-72 shrink-0 border-r border-black/10 bg-black/[0.025] md:block">
        <Sidebar view={view} navigate={navigate} onNewFolder={newFolder} />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/30" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 w-[min(85vw,20rem)] bg-desk pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] shadow-2xl">
            <div className="flex h-12 items-center justify-between px-3">
              <span className="text-[17px] font-semibold">Notepad</span>
              <button type="button" aria-label="Close menu" className="grid size-9 place-items-center rounded-full hover:bg-black/10" onClick={() => setDrawer(false)}><X size={20} /></button>
            </div>
            <div className="h-[calc(100%-3rem)]"><Sidebar view={view} navigate={navigate} onNewFolder={newFolder} /></div>
          </div>
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-3">
          <button type="button" aria-label="Open menu" className="grid size-9 place-items-center rounded-full hover:bg-black/10 md:hidden" onClick={() => setDrawer(true)}><Menu size={20} /></button>
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold md:invisible">{view.kind === "folder" ? "" : title}</span>
          <SyncIndicator />
        </header>
        {sync.conflicts > 0 && (
          <div role="status" className="mx-3 mb-1 flex items-center justify-between gap-3 rounded-lg bg-amber-100 px-3 py-2 text-[14px]">
            <span>{sync.conflicts === 1 ? "A note was" : `${sync.conflicts} notes were`} edited on two devices. Both versions are kept: look for “conflicted copy”.</span>
            <button type="button" className="link-btn text-[14px]" onClick={() => void engine?.acknowledgeConflicts()}>Dismiss</button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          {view.kind === "home" && <HomeView navigate={navigate} lastFolderId={lastFolderId} onNewFolder={newFolder} />}
          {view.kind === "folder" && <FolderWorkspace key={view.id} folderId={view.id} focusNoteId={view.focusNoteId} navigate={navigate} />}
          {view.kind === "trash" && <TrashView />}
          {view.kind === "device" && <DeviceView />}
        </div>
      </main>

      {editor && <FolderEditor target={editor} onClose={() => setEditor(null)} onCreated={(f) => navigate({ kind: "folder", id: f.id })} />}
    </div>
  );
}
