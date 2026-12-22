"use client";

import { buildTree, type FolderNode } from "@/lib/domain/tree";
import type { Folder } from "@/lib/domain/types";
import { Modal } from "./Modal";

/** Choose a destination folder. Folders in `exclude` (e.g. the one being moved and its subfolders) are disabled. */
export function FolderPicker(props: {
  title: string;
  folders: Folder[];
  exclude?: Set<string>;
  allowTopLevel?: boolean;
  onPick: (folderId: string | null) => void;
  onClose: () => void;
}) {
  const { title, folders, exclude = new Set<string>(), allowTopLevel = false, onPick, onClose } = props;
  const row = (node: FolderNode, depth: number) => (
    <li key={node.folder.id}>
      <button
        type="button"
        disabled={exclude.has(node.folder.id)}
        onClick={() => onPick(node.folder.id)}
        className="flex h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-black/5 disabled:opacity-40"
        style={{ paddingLeft: `${0.5 + depth * 1.1}rem` }}
      >
        <span aria-hidden>{node.folder.emoji ?? "📁"}</span>
        <span className="truncate">{node.folder.name}</span>
      </button>
      {node.children.length > 0 && <ul className="m-0 list-none p-0">{node.children.map((c) => row(c, depth + 1))}</ul>}
    </li>
  );
  const tree = buildTree(folders);
  return (
    <Modal title={title} onClose={onClose}>
      <ul className="m-0 max-h-[50dvh] list-none overflow-y-auto p-0">
        {allowTopLevel && (
          <li>
            <button type="button" onClick={() => onPick(null)} className="flex h-11 w-full items-center rounded-lg px-2 text-left hover:bg-black/5">
              Top level
            </button>
          </li>
        )}
        {tree.map((n) => row(n, 0))}
      </ul>
      {tree.length === 0 && !allowTopLevel && <p className="m-0 text-ink-soft">No folders yet.</p>}
      <div className="mt-3 flex justify-end">
        <button type="button" className="link-btn" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}
