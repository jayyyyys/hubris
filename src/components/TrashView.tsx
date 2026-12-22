"use client";

import { FileText, Folder as FolderIcon } from "lucide-react";
import { useState } from "react";
import type { TrashEntry } from "@/lib/local/repo";
import { useLive } from "@/lib/ui/useLive";
import { Modal } from "./Modal";
import { useWorkspace } from "./WorkspaceProvider";

const DAY = 86_400_000;

export function TrashView() {
  const { repo } = useWorkspace();
  const entries = useLive(() => repo.trashEntries(), [repo]);
  const [confirm, setConfirm] = useState<TrashEntry | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function restore(entry: TrashEntry) {
    const res = entry.kind === "folder" ? await repo.restoreFolderTree(entry.id) : await repo.restoreNote(entry.id);
    setMessage(res.movedToRecovered
      ? `“${entry.name}” was restored to the Recovered folder, because its original location is in the Trash.`
      : `“${entry.name}” was restored.`);
  }

  return (
    <div className="mx-auto h-full w-full max-w-2xl overflow-y-auto px-4 py-4">
      <p className="m-0 mb-3 text-[15px] text-ink-soft">Items are deleted for good 120 days after they were moved here.</p>
      <p role="status" className="m-0 min-h-6 text-[14px]">{message}</p>
      {entries && entries.length === 0 && <p className="mt-8 text-center text-ink-soft">The Trash is empty.</p>}
      <ul className="m-0 grid list-none gap-2 p-0">
        {(entries ?? []).map((e) => {
          const daysLeft = Math.max(0, Math.ceil((new Date(e.expires_at).getTime() - Date.now()) / DAY));
          return (
            <li key={e.id} className="flex items-center gap-3 rounded-xl bg-white/70 px-3 py-2">
              {e.kind === "folder" ? <FolderIcon size={20} aria-hidden /> : <FileText size={20} aria-hidden />}
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate font-medium">{e.name}{e.kind === "folder" ? " (folder and everything in it)" : ""}</p>
                <p className="m-0 text-[13px] text-ink-soft">
                  Deleted {new Date(e.deleted_at).toLocaleDateString(undefined, { dateStyle: "medium" })} · {daysLeft} day{daysLeft === 1 ? "" : "s"} left
                </p>
              </div>
              <button type="button" className="link-btn text-[15px]" onClick={() => void restore(e)}>Restore</button>
              <button type="button" className="link-btn text-[15px] text-danger" onClick={() => setConfirm(e)}>Delete forever</button>
            </li>
          );
        })}
      </ul>
      {confirm && (
        <Modal title="Delete forever?" onClose={() => setConfirm(null)}>
          <p className="m-0 mb-4">
            “{confirm.name}”{confirm.kind === "folder" ? ", every folder inside it and all their notes" : ""} will be permanently deleted,
            including attachments and version history. This can’t be undone.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="h-11 rounded-full px-4 hover:bg-black/5" onClick={() => setConfirm(null)}>Cancel</button>
            <button type="button" className="btn bg-danger" onClick={async () => { await repo.purgeTrashRoot(confirm.id); setConfirm(null); }}>Delete forever</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
