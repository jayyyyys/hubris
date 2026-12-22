"use client";

import { CheckCircle2, Circle, FolderInput, FolderPlus, Plus, Settings2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { descendantIds, folderPath } from "@/lib/domain/tree";
import type { Note } from "@/lib/domain/types";
import type { Navigate } from "@/lib/ui/nav";
import { useLive } from "@/lib/ui/useLive";
import { FolderEditor, type FolderEditorMode } from "./FolderEditor";
import { FolderPicker } from "./FolderPicker";
import { NoteEditor } from "./NoteEditor";
import { useWorkspace } from "./WorkspaceProvider";

const iconBtn = "grid size-9 place-items-center rounded-full text-ink-soft hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-ink";

function NotePage(props: {
  note: Note;
  focused: boolean;
  mountEditor: boolean;
  autoFocus: boolean;
  setRef: (el: HTMLElement | null) => void;
  onFocus: () => void;
  onTrash: () => void;
  onMove: () => void;
}) {
  const { note, focused, mountEditor, autoFocus, setRef, onFocus, onTrash, onMove } = props;
  const { repo } = useWorkspace();
  const [draft, setDraft] = useState<string | null>(null);
  const completed = note.status === "completed";

  async function commitTitle() {
    if (draft !== null && draft !== note.title) await repo.setNoteTitle(note.id, draft);
    setDraft(null);
  }

  return (
    <article ref={setRef} data-note-id={note.id} data-focused={focused} onClickCapture={onFocus} aria-label={note.title}
      className="note-card sheet flex h-full flex-col">
      <header className="ruled pl-14 pr-3">
        <div className="flex h-[var(--line)] items-center gap-2">
          <input aria-label="Note title" value={draft ?? note.title} placeholder="Untitled Note"
            onFocus={() => setDraft(note.title)} onChange={(e) => setDraft(e.target.value)} onBlur={() => void commitTitle()}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
            maxLength={500} className="field min-w-0 flex-1 truncate text-[18px] font-bold" />
          <button type="button" aria-pressed={completed} aria-label={completed ? "Completed. Mark as active" : "Active. Mark as completed"}
            onClick={() => void repo.setNoteStatus(note.id, completed ? "active" : "completed")} className={iconBtn}>
            {completed ? <CheckCircle2 size={22} className="text-emerald-700" /> : <Circle size={22} />}
          </button>
        </div>
        <div className="flex h-[var(--line)] items-center justify-between text-[13px] text-ink-soft">
          <span>{new Date(note.updated_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}{completed ? " · Completed" : ""}</span>
          <span className="flex gap-1">
            <button type="button" aria-label="Move note to another folder" onClick={onMove} className={`${iconBtn} size-8`}><FolderInput size={17} /></button>
            <button type="button" aria-label="Move note to Trash" onClick={onTrash} className={`${iconBtn} size-8`}><Trash2 size={17} /></button>
          </span>
        </div>
      </header>
      <div className="note-scroll ruled ruled-local min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {mountEditor ? (
          <NoteEditor note={note} autoFocus={autoFocus} />
        ) : (
          <div className="note-editor whitespace-pre-wrap text-ink/80" aria-hidden>{note.content_text.split("\n").slice(0, 12).join("\n")}</div>
        )}
      </div>
    </article>
  );
}

export function FolderWorkspace(props: { folderId: string; focusNoteId?: string; navigate: Navigate }) {
  const { folderId, focusNoteId, navigate } = props;
  const { repo } = useWorkspace();
  const result = useLive(async () => ({ folder: (await repo.getFolder(folderId)) ?? null }), [repo, folderId]);
  const notes = useLive(() => repo.listNotes(folderId), [repo, folderId]);
  const subfolders = useLive(() => repo.listChildFolders(folderId), [repo, folderId]);
  const allFolders = useLive(() => repo.listAllFolders(), [repo]);
  const [focusedId, setFocusedId] = useState<string | null>(focusNoteId ?? null);
  const [justCreated, setJustCreated] = useState<string | null>(null);
  const [editor, setEditor] = useState<FolderEditorMode | null>(null);
  const [moving, setMoving] = useState<Note | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  const frame = useRef<number | null>(null);
  const programmaticUntil = useRef(0);
  const loaded = notes !== undefined;

  const reveal = useCallback((id: string, smooth = false) => {
    // While we scroll a page into view on purpose, ignore the scroll events it causes.
    programmaticUntil.current = Date.now() + (smooth ? 900 : 250);
    requestAnimationFrame(() => cards.current.get(id)?.scrollIntoView({ inline: "center", block: "nearest", behavior: smooth ? "smooth" : "auto" }));
  }, []);

  // Opening a folder (or arriving from the dashboard) focuses the requested notepage, else the first.
  useEffect(() => {
    if (!notes) return;
    const target = focusNoteId && notes.some((n) => n.id === focusNoteId) ? focusNoteId : notes[0]?.id ?? null;
    setFocusedId(target);
    if (target) reveal(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderId, focusNoteId, loaded]);

  // A page created with the + button slides into view and takes the cursor.
  useEffect(() => {
    if (justCreated && cards.current.has(justCreated)) reveal(justCreated, true);
  }, [justCreated, notes, reveal]);

  const onScroll = () => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const box = scroller.current;
      if (!box || Date.now() < programmaticUntil.current) return;
      // Swiping decides the focused page when roughly one page fits (phones). On wide screens
      // several pages are visible at once, so focus follows clicks instead of scroll position.
      const first = cards.current.values().next().value as HTMLElement | undefined;
      if (first && box.clientWidth > first.getBoundingClientRect().width * 1.8) return;
      const mid = box.getBoundingClientRect().left + box.clientWidth / 2;
      let best: { id: string; d: number } | null = null;
      for (const [id, el] of cards.current) {
        const r = el.getBoundingClientRect();
        const d = Math.abs(r.left + r.width / 2 - mid);
        if (!best || d < best.d) best = { id, d };
      }
      if (best) setFocusedId((cur) => (cur === best.id ? cur : best.id));
    });
  };

  // A mouse wheel over the gutter moves the workspace sideways; over a note it scrolls the note.
  const onWheel = (e: React.WheelEvent) => {
    if ((e.target as HTMLElement).closest(".note-scroll") || !scroller.current) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) scroller.current.scrollLeft += e.deltaY;
  };

  async function newNote() {
    const note = await repo.createNote(folderId);
    setJustCreated(note.id);
    setFocusedId(note.id);
  }

  async function trashNote(note: Note) {
    const list = notes ?? [];
    const i = list.findIndex((n) => n.id === note.id);
    const next = list[i + 1] ?? list[i - 1] ?? null; // focus moves to the page on the right
    await repo.trashNote(note.id);
    setFocusedId(next?.id ?? null);
    if (next) reveal(next.id, true);
  }

  if (result && !result.folder) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-ink-soft">
        <div>
          <p className="m-0">This folder isn’t available any more.</p>
          <button type="button" className="link-btn mt-2" onClick={() => navigate({ kind: "home" })}>Go to Home</button>
        </div>
      </div>
    );
  }
  const folder = result?.folder ?? null;
  const focusedIndex = (notes ?? []).findIndex((n) => n.id === focusedId);
  const path = allFolders && folder ? folderPath(allFolders, folder.id) : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
        <div className="min-w-0 flex-1">
          {path.length > 1 && (
            <p className="m-0 truncate text-[13px] leading-5 text-ink-soft">{path.slice(0, -1).map((p) => p.name).join(" / ")}</p>
          )}
          <h1 className="m-0 flex items-center gap-2 truncate text-[22px] font-bold leading-8">
            <span aria-hidden>{folder?.emoji ?? "📁"}</span>
            <span className="truncate">{folder?.name ?? ""}</span>
            {folder?.color && <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: folder.color }} />}
          </h1>
        </div>
        <button type="button" className={iconBtn} aria-label="New subfolder" onClick={() => setEditor({ mode: "create", parentId: folderId })}><FolderPlus size={20} /></button>
        <button type="button" className={iconBtn} aria-label="Edit folder" onClick={() => folder && setEditor({ mode: "edit", folder })}><Settings2 size={20} /></button>
        <button type="button" className={`${iconBtn} bg-ink text-paper hover:bg-ink/85`} aria-label="New notepage" onClick={() => void newNote()}><Plus size={20} /></button>
      </div>
      {subfolders && subfolders.length > 0 && (
        <ul className="m-0 flex list-none gap-2 overflow-x-auto px-4 pb-2">
          {subfolders.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => navigate({ kind: "folder", id: s.id })} className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full bg-black/[0.06] px-3 text-[14px] hover:bg-black/10">
                <span aria-hidden>{s.emoji ?? "📁"}</span>{s.name}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="workspace-wrap relative min-h-0 flex-1">
        {loaded && notes.length === 0 ? (
          <div className="grid h-full place-items-center">
            <button type="button" onClick={() => void newNote()} aria-label="New notepage"
              className="grid size-24 place-items-center rounded-full text-ink/25 transition-colors hover:text-ink/45 focus-visible:outline-2 focus-visible:outline-ink">
              <Plus size={64} strokeWidth={1.25} />
            </button>
          </div>
        ) : (
          <div ref={scroller} className="workspace" onScroll={onScroll} onWheel={onWheel} tabIndex={-1}>
            {(notes ?? []).map((note, i) => (
              <NotePage key={note.id} note={note} focused={note.id === focusedId}
                mountEditor={focusedIndex < 0 ? i === 0 : Math.abs(i - focusedIndex) <= 1}
                autoFocus={note.id === justCreated}
                setRef={(el) => { if (el) cards.current.set(note.id, el); else cards.current.delete(note.id); }}
                onFocus={() => { if (note.id !== focusedId) { setFocusedId(note.id); reveal(note.id, true); } }}
                onTrash={() => void trashNote(note)} onMove={() => setMoving(note)} />
            ))}
          </div>
        )}
      </div>

      {editor && (
        <FolderEditor target={editor} onClose={() => setEditor(null)}
          onCreated={(f) => navigate({ kind: "folder", id: f.id })}
          onTrashed={(id) => {
            const doomed = allFolders ? descendantIds(allFolders, id) : new Set([id]);
            if (doomed.has(folderId)) navigate({ kind: "home" });
          }} />
      )}
      {moving && allFolders && (
        <FolderPicker title={`Move “${moving.title}” to`} folders={allFolders} onClose={() => setMoving(null)}
          onPick={async (dest) => {
            if (dest) await repo.moveNote(moving.id, dest);
            setMoving(null);
          }} />
      )}
    </div>
  );
}
