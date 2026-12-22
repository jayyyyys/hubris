"use client";

import { ChevronRight, FolderPlus, Home, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildTree, folderPath, type FolderNode } from "@/lib/domain/tree";
import type { Navigate, View } from "@/lib/ui/nav";
import { useLive } from "@/lib/ui/useLive";
import { useWorkspace } from "./WorkspaceProvider";

const rowBase = "flex h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-[16px] hover:bg-black/5";

export function Sidebar(props: { view: View; navigate: Navigate; onNewFolder: () => void }) {
  const { view, navigate, onNewFolder } = props;
  const { repo, email } = useWorkspace();
  const folders = useLive(() => repo.listAllFolders(), [repo]);
  const counts = useLive(async () => {
    const m = new Map<string, number>();
    await repo.db.notes.filter((n) => !n.deleted_at).each((n) => m.set(n.folder_id, (m.get(n.folder_id) ?? 0) + 1));
    return m;
  }, [repo]);
  const trashCount = useLive(async () => (await repo.trashEntries()).length, [repo]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const tree = useMemo(() => buildTree(folders ?? []), [folders]);
  const selectedId = view.kind === "folder" ? view.id : null;

  // Keep the selected folder visible by expanding its ancestors.
  useEffect(() => {
    if (!selectedId || !folders) return;
    const ancestors = folderPath(folders, selectedId).slice(0, -1).map((f) => f.id);
    if (ancestors.length) setOpen((prev) => new Set([...prev, ...ancestors]));
  }, [selectedId, folders]);

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderNode = (node: FolderNode, depth: number) => {
    const { folder } = node;
    const expanded = open.has(folder.id);
    const selected = selectedId === folder.id;
    return (
      <li key={folder.id}>
        <div className={`${rowBase} ${selected ? "bg-black/[0.07] font-semibold" : ""}`} style={{ paddingLeft: `${0.25 + depth * 1.1}rem` }}>
          <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-black/5 disabled:opacity-0"
            disabled={node.children.length === 0} aria-label={expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
            aria-expanded={node.children.length ? expanded : undefined} onClick={() => toggle(folder.id)}>
            <ChevronRight size={16} className={`transition-transform ${expanded ? "rotate-90" : ""}`} />
          </button>
          <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-2 text-left" aria-current={selected ? "page" : undefined}
            onClick={() => navigate({ kind: "folder", id: folder.id })}>
            <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-md text-[15px]" style={{ background: folder.color ? `${folder.color}55` : undefined }}>
              {folder.emoji ?? "📁"}
            </span>
            <span className="truncate">{folder.name}</span>
          </button>
          <span className="text-[13px] text-ink-soft">{counts?.get(folder.id) || ""}</span>
        </div>
        {expanded && node.children.length > 0 && <ul className="m-0 list-none p-0">{node.children.map((c) => renderNode(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav aria-label="Folders" className="flex h-full flex-col gap-1 p-2">
      <button type="button" className={`${rowBase} ${view.kind === "home" ? "bg-black/[0.07] font-semibold" : ""}`} onClick={() => navigate({ kind: "home" })}
        aria-current={view.kind === "home" ? "page" : undefined}>
        <Home size={18} aria-hidden /> Home
      </button>
      <div className="mt-2 flex items-center justify-between px-2 text-[13px] text-ink-soft">
        <span>Folders</span>
        <button type="button" onClick={onNewFolder} aria-label="New folder" className="grid size-8 place-items-center rounded-md hover:bg-black/5">
          <FolderPlus size={18} />
        </button>
      </div>
      <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
        {folders && tree.length === 0 && <li className="px-2 py-2 text-[15px] text-ink-soft">No folders yet. Create one with the button above.</li>}
        {tree.map((n) => renderNode(n, 0))}
      </ul>
      <button type="button" className={`${rowBase} ${view.kind === "trash" ? "bg-black/[0.07] font-semibold" : ""}`} onClick={() => navigate({ kind: "trash" })}
        aria-current={view.kind === "trash" ? "page" : undefined}>
        <Trash2 size={18} aria-hidden /> Trash <span className="ml-auto text-[13px] text-ink-soft">{trashCount || ""}</span>
      </button>
      <button type="button" className={`${rowBase} text-ink-soft ${view.kind === "device" ? "bg-black/[0.07]" : ""}`} onClick={() => navigate({ kind: "device" })}>
        <Smartphone size={18} aria-hidden /> <span className="truncate text-[14px]">{email ?? "This device"}</span>
      </button>
    </nav>
  );
}
