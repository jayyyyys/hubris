import { compareKeys } from "./ordering";
import type { Folder } from "./types";

export interface FolderNode {
  folder: Folder;
  children: FolderNode[];
}

/** Arrange live folders as a tree. Folders whose parent isn't in the list are treated as top level. */
export function buildTree(folders: Folder[]): FolderNode[] {
  const byParent = new Map<string | null, Folder[]>();
  const ids = new Set(folders.map((f) => f.id));
  for (const f of folders) {
    const key = f.parent_id && ids.has(f.parent_id) ? f.parent_id : null;
    byParent.set(key, [...(byParent.get(key) ?? []), f]);
  }
  const build = (parent: string | null): FolderNode[] =>
    (byParent.get(parent) ?? []).sort(compareKeys).map((folder) => ({ folder, children: build(folder.id) }));
  return build(null);
}

/** The folder itself plus everything nested inside it. */
export function descendantIds(folders: Folder[], id: string): Set<string> {
  const out = new Set<string>([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) {
      if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

export function folderPath(folders: Folder[], id: string): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: Folder[] = [];
  for (let cur = byId.get(id); cur; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined) path.unshift(cur);
  return path;
}
