"use client";

import { useState, type FormEvent } from "react";
import { descendantIds } from "@/lib/domain/tree";
import type { Folder } from "@/lib/domain/types";
import { DomainError } from "@/lib/local/repo";
import { COLOR_CHOICES } from "@/lib/ui/nav";
import { useLive } from "@/lib/ui/useLive";
import { FolderPicker } from "./FolderPicker";
import { Modal } from "./Modal";
import { useWorkspace } from "./WorkspaceProvider";

export type FolderEditorMode = { mode: "create"; parentId: string | null } | { mode: "edit"; folder: Folder };

/** Create a folder, or rename / recolour / re-icon / move / delete an existing one. */
export function FolderEditor(props: {
  target: FolderEditorMode;
  onClose: () => void;
  onCreated?: (folder: Folder) => void;
  onTrashed?: (folderId: string) => void;
}) {
  const { target, onClose, onCreated, onTrashed } = props;
  const { repo } = useWorkspace();
  const existing = target.mode === "edit" ? target.folder : null;
  const [name, setName] = useState(existing?.name ?? "");
  const [emoji, setEmoji] = useState(existing?.emoji ?? "");
  const [color, setColor] = useState<string | null>(existing?.color ?? null);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const all = useLive(() => repo.listAllFolders(), [repo]);

  const fail = (e: unknown) => setError(e instanceof DomainError ? e.message : "Couldn't save. Try again.");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (existing) {
        await repo.updateFolder(existing.id, { name, color, emoji: emoji.trim() || null });
      } else if (target.mode === "create") {
        const created = await repo.createFolder({ name, color, emoji: emoji.trim() || null, parent_id: target.parentId });
        onCreated?.(created);
      }
      onClose();
    } catch (err) {
      fail(err);
    }
  }

  async function onDelete() {
    if (!existing) return;
    try {
      await repo.trashFolder(existing.id);
      onTrashed?.(existing.id);
      onClose();
    } catch (err) {
      fail(err);
    }
  }

  if (moving && existing && all) {
    return (
      <FolderPicker
        title={`Move “${existing.name}” to`}
        folders={all}
        exclude={descendantIds(all, existing.id)}
        allowTopLevel
        onClose={() => setMoving(false)}
        onPick={async (dest) => {
          try {
            await repo.moveFolder(existing.id, dest);
            onClose();
          } catch (err) {
            setMoving(false);
            fail(err);
          }
        }}
      />
    );
  }

  return (
    <Modal title={existing ? "Edit folder" : target.mode === "create" && target.parentId ? "New subfolder" : "New folder"} onClose={onClose}>
      <form onSubmit={onSubmit} className="grid gap-3">
        <label className="grid gap-1 text-[15px] text-ink-soft">
          Name
          <input className="h-11 rounded-lg border border-black/15 bg-white px-3 text-[17px] text-ink" value={name}
            onChange={(e) => setName(e.target.value)} maxLength={200} required autoFocus />
        </label>
        <label className="grid gap-1 text-[15px] text-ink-soft">
          Icon (one emoji)
          <input className="h-11 rounded-lg border border-black/15 bg-white px-3 text-[17px] text-ink" value={emoji}
            onChange={(e) => setEmoji(e.target.value)} placeholder="Tap, then use the emoji keyboard" inputMode="text" />
        </label>
        <fieldset className="m-0 grid gap-1 border-0 p-0 text-[15px] text-ink-soft">
          <legend className="mb-1 p-0">Colour</legend>
          <div className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={color === null} onClick={() => setColor(null)}
              className="h-9 rounded-full border border-black/20 px-3 text-[14px] text-ink aria-pressed:bg-ink aria-pressed:text-paper">None</button>
            {COLOR_CHOICES.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={color === c} onClick={() => setColor(c)}
                className="size-9 rounded-full border-2 border-transparent aria-pressed:border-ink" style={{ background: c }} />
            ))}
          </div>
        </fieldset>
        <p role="alert" className="m-0 min-h-6 text-[14px] text-danger">{error}</p>
        <div className="flex items-center justify-between gap-3">
          {existing ? (
            <div className="flex gap-4 text-[15px]">
              <button type="button" className="link-btn" onClick={() => setMoving(true)}>Move…</button>
              <button type="button" className="link-btn text-danger" onClick={onDelete}>Move to Trash</button>
            </div>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" className="h-11 rounded-full px-4 hover:bg-black/5" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn">Save</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
