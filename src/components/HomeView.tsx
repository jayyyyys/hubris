"use client";

import { CheckCircle2, FilePlus, FolderPlus } from "lucide-react";
import { useState } from "react";
import { folderPath } from "@/lib/domain/tree";
import type { Navigate } from "@/lib/ui/nav";
import { useLive } from "@/lib/ui/useLive";
import { useWorkspace } from "./WorkspaceProvider";

type Sort = "modified_desc" | "created_desc" | "created_asc";
const SORT_LABEL: Record<Sort, string> = {
  modified_desc: "Recently modified",
  created_desc: "Newest first",
  created_asc: "Oldest first",
};

export function HomeView(props: { navigate: Navigate; lastFolderId: string | null; onNewFolder: () => void }) {
  const { navigate, lastFolderId, onNewFolder } = props;
  const { repo } = useWorkspace();
  const [sort, setSort] = useState<Sort>("modified_desc");
  const counts = useLive(() => repo.counts(), [repo]);
  const folders = useLive(() => repo.listAllFolders(), [repo]);
  const topLevel = useLive(() => repo.listChildFolders(null), [repo]);
  const perFolder = useLive(async () => {
    const m = new Map<string, number>();
    await repo.db.notes.filter((n) => !n.deleted_at).each((n) => m.set(n.folder_id, (m.get(n.folder_id) ?? 0) + 1));
    return m;
  }, [repo]);
  const notes = useLive(async () => {
    const rows = await repo.db.notes.filter((n) => !n.deleted_at).toArray();
    const by = {
      modified_desc: (a: { updated_at: string }, b: { updated_at: string }) => (a.updated_at < b.updated_at ? 1 : -1),
      created_desc: (a: { created_at: string }, b: { created_at: string }) => (a.created_at < b.created_at ? 1 : -1),
      created_asc: (a: { created_at: string }, b: { created_at: string }) => (a.created_at < b.created_at ? -1 : 1),
    }[sort];
    return rows.sort(by).slice(0, 15);
  }, [repo, sort]);

  const targetFolder = lastFolderId && folders?.some((f) => f.id === lastFolderId) ? lastFolderId : topLevel?.[0]?.id ?? null;

  async function quickNote() {
    if (!targetFolder) return;
    const note = await repo.createNote(targetFolder);
    navigate({ kind: "folder", id: targetFolder, focusNoteId: note.id });
  }

  return (
    <div className="mx-auto h-full w-full max-w-3xl overflow-y-auto px-4 py-4">
      <section aria-label="Totals" className="grid grid-cols-2 gap-3">
        <div className="sheet sheet-flat px-5 py-3"><p className="m-0 text-[13px] text-ink-soft">Active notepages</p><p className="m-0 text-[32px] font-bold leading-10">{counts?.active ?? "–"}</p></div>
        <div className="sheet sheet-flat px-5 py-3"><p className="m-0 text-[13px] text-ink-soft">Completed</p><p className="m-0 text-[32px] font-bold leading-10">{counts?.completed ?? "–"}</p></div>
      </section>

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="btn flex items-center gap-2" disabled={!targetFolder} onClick={() => void quickNote()}><FilePlus size={18} aria-hidden /> New notepage</button>
        <button type="button" className="flex h-9 items-center gap-2 self-center rounded-full px-3 hover:bg-black/5" onClick={onNewFolder}><FolderPlus size={18} aria-hidden /> New folder</button>
      </div>

      <h2 className="mb-1 mt-6 text-[17px] font-semibold">Folders</h2>
      {topLevel && topLevel.length === 0 && <p className="m-0 text-ink-soft">No folders yet. Create one to start taking notes. Folders you have on other devices appear after the first sync.</p>}
      <ul className="m-0 grid list-none gap-1 p-0 sm:grid-cols-2">
        {(topLevel ?? []).map((f) => (
          <li key={f.id}>
            <button type="button" onClick={() => navigate({ kind: "folder", id: f.id })} className="flex h-12 w-full items-center gap-3 rounded-xl bg-white/70 px-3 text-left hover:bg-white">
              <span aria-hidden>{f.emoji ?? "📁"}</span>
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.color && <span aria-hidden className="size-2.5 rounded-full" style={{ background: f.color }} />}
              <span className="text-[13px] text-ink-soft">{perFolder?.get(f.id) ?? 0}</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="mb-1 mt-6 flex items-center justify-between">
        <h2 className="m-0 text-[17px] font-semibold">Notepages</h2>
        <label className="flex items-center gap-2 text-[14px] text-ink-soft">
          <span className="sr-only sm:not-sr-only">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-9 rounded-lg border border-black/15 bg-white px-2 text-ink">
            {(Object.keys(SORT_LABEL) as Sort[]).map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
          </select>
        </label>
      </div>
      {notes && notes.length === 0 && <p className="m-0 text-ink-soft">No notepages yet.</p>}
      <ul className="m-0 grid list-none gap-1 p-0">
        {(notes ?? []).map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => navigate({ kind: "folder", id: n.folder_id, focusNoteId: n.id })}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-white/70 px-3 py-1 text-left hover:bg-white">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{n.title}</span>
                <span className="block truncate text-[13px] text-ink-soft">
                  {folders ? folderPath(folders, n.folder_id).map((p) => p.name).join(" / ") : ""} ·{" "}
                  {new Date(sort === "modified_desc" ? n.updated_at : n.created_at).toLocaleDateString(undefined, { dateStyle: "medium" })}
                </span>
              </span>
              {n.status === "completed" && <CheckCircle2 size={18} className="text-emerald-700" aria-label="Completed" />}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
