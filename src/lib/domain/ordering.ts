import { generateKeyBetween } from "fractional-indexing";

/**
 * Manual ordering uses fractional (string) keys so a page can be inserted between two others by
 * changing a single row. This is what keeps offline reorders on two devices from colliding.
 * Keys are compared byte-wise (`collate "C"` in Postgres, plain `<` in JS).
 */
export function compareKeys(a: { sort_key: string; id: string }, b: { sort_key: string; id: string }): number {
  if (a.sort_key < b.sort_key) return -1;
  if (a.sort_key > b.sort_key) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Key for inserting at `index` within an already-sorted sibling list (index = length appends). */
export function keyForIndex(siblings: { sort_key: string }[], index: number = siblings.length): string {
  const i = Math.max(0, Math.min(index, siblings.length));
  const before = i > 0 ? (siblings[i - 1]?.sort_key ?? null) : null;
  const after = i < siblings.length ? (siblings[i]?.sort_key ?? null) : null;
  if (before !== null && after !== null && before >= after) {
    // Duplicate keys (possible after concurrent offline edits): fall back to just after `before`.
    return generateKeyBetween(before, null);
  }
  return generateKeyBetween(before, after);
}
