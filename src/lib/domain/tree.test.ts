import { describe, expect, it } from "vitest";
import { buildTree, descendantIds, folderPath } from "./tree";
import type { Folder } from "./types";

const f = (id: string, parent_id: string | null, sort_key: string): Folder => ({
  id, user_id: "u", parent_id, name: id, color: null, emoji: null, sort_key, deleted_at: null,
  deleted_root_id: null, created_at: "", updated_at: "", version: 1,
});

const rows = [f("projects", null, "a1"), f("tasks", null, "a0"), f("site", "projects", "a0"), f("research", "site", "a0"), f("orphan", "gone", "a2")];

describe("folder tree helpers", () => {
  it("orders siblings by their manual order and nests children", () => {
    const tree = buildTree(rows);
    expect(tree.map((n) => n.folder.id)).toEqual(["tasks", "projects", "orphan"]);
    expect(tree[1]!.children[0]!.children[0]!.folder.id).toBe("research");
  });
  it("finds every descendant, never including unrelated folders", () => {
    expect([...descendantIds(rows, "projects")].sort()).toEqual(["projects", "research", "site"]);
    expect([...descendantIds(rows, "tasks")]).toEqual(["tasks"]);
  });
  it("builds a path from the top", () => {
    expect(folderPath(rows, "research").map((x) => x.id)).toEqual(["projects", "site", "research"]);
    expect(folderPath(rows, "nope")).toEqual([]);
  });
});
