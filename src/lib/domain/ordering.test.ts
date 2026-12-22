import { describe, expect, it } from "vitest";
import { compareKeys, keyForIndex } from "./ordering";

type Row = { id: string; sort_key: string };

function insertAt(rows: Row[], id: string, index?: number): Row[] {
  const sorted = [...rows].sort(compareKeys);
  const key = keyForIndex(sorted, index);
  return [...sorted, { id, sort_key: key }].sort(compareKeys);
}

describe("fractional ordering", () => {
  it("appends in order", () => {
    let rows: Row[] = [];
    for (const id of ["a", "b", "c", "d"]) rows = insertAt(rows, id);
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("inserts at the front and in the middle without touching other rows", () => {
    let rows: Row[] = [];
    for (const id of ["a", "b", "c"]) rows = insertAt(rows, id);
    const before = rows.map((r) => ({ ...r }));
    rows = insertAt(rows, "front", 0);
    rows = insertAt(rows, "mid", 2);
    expect(rows.map((r) => r.id)).toEqual(["front", "a", "mid", "b", "c"]);
    for (const original of before) expect(rows.find((r) => r.id === original.id)?.sort_key).toBe(original.sort_key);
  });
  it("survives many insertions at the same spot", () => {
    let rows: Row[] = insertAt(insertAt([], "a"), "z");
    for (let i = 0; i < 200; i++) rows = insertAt(rows, `n${i}`, 1);
    expect(rows[0]?.id).toBe("a");
    expect(rows[rows.length - 1]?.id).toBe("z");
    expect(new Set(rows.map((r) => r.sort_key)).size).toBe(rows.length);
  });
  it("clamps out-of-range indexes and tolerates duplicate keys", () => {
    const rows: Row[] = [{ id: "a", sort_key: "a0" }, { id: "b", sort_key: "a1" }];
    expect(keyForIndex(rows, 99) > "a1").toBe(true);
    expect(keyForIndex(rows, -5) < "a0").toBe(true);
    const dup = [{ sort_key: "a0" }, { sort_key: "a0" }];
    expect(keyForIndex(dup, 1) > "a0").toBe(true);
  });
  it("breaks ties by id deterministically", () => {
    const rows: Row[] = [{ id: "b", sort_key: "a0" }, { id: "a", sort_key: "a0" }];
    expect(rows.sort(compareKeys).map((r) => r.id)).toEqual(["a", "b"]);
  });
});
