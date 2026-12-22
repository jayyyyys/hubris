import { describe, expect, it } from "vitest";
import { runCleanup, type CleanupClient } from "./cleanup";

type Call = { fn: string; args?: Record<string, unknown> };

function fakeClient(opts: {
  roots?: { user_id: string; root_id: string; kind: string; deleted_at: string }[];
  paths?: Record<string, string[]>;
  removeError?: string;
  purgeError?: string;
}) {
  const calls: Call[] = [];
  const removed: string[][] = [];
  const client: CleanupClient = {
    async rpc(fn, args) {
      calls.push({ fn, args });
      if (fn === "expired_trash_roots") return { data: opts.roots ?? [], error: null };
      if (fn === "trash_root_attachment_paths") return { data: opts.paths?.[String(args?.p_root)] ?? [], error: null };
      if (fn === "purge_trash_root") return opts.purgeError ? { data: null, error: { message: opts.purgeError } } : { data: { notes_deleted: 1, folders_deleted: 0 }, error: null };
      if (fn === "prune_note_versions") return { data: 3, error: null };
      if (fn === "prune_tombstones") return { data: 2, error: null };
      return { data: null, error: { message: `unexpected rpc ${fn}` } };
    },
    storage: {
      from: () => ({
        async remove(paths: string[]) {
          removed.push(paths);
          return { error: opts.removeError ? { message: opts.removeError } : null };
        },
      }),
    },
  };
  return { client, calls, removed };
}

const NOW = new Date("2027-04-30T00:00:00Z");

describe("runCleanup", () => {
  it("asks for entries older than exactly 120 days, measured from the run time", async () => {
    const { client, calls } = fakeClient({});
    const summary = await runCleanup(client, NOW);
    expect(calls[0]).toEqual({ fn: "expired_trash_roots", args: { p_cutoff: "2026-12-31T00:00:00.000Z" } });
    expect(summary.cutoff).toBe("2026-12-31T00:00:00.000Z");
    expect(summary.versionsPruned).toBe(3);
    expect(summary.tombstonesPruned).toBe(2);
  });

  it("deletes storage objects first, then purges the database rows", async () => {
    const { client, calls, removed } = fakeClient({
      roots: [{ user_id: "u1", root_id: "r1", kind: "folder", deleted_at: "2026-12-01T00:00:00Z" }],
      paths: { r1: ["u1/n1/a", "u1/n1/b"] },
    });
    const summary = await runCleanup(client, NOW);
    expect(removed).toEqual([["u1/n1/a", "u1/n1/b"]]);
    const order = calls.map((c) => c.fn);
    expect(order.indexOf("trash_root_attachment_paths")).toBeLessThan(order.indexOf("purge_trash_root"));
    expect(summary).toMatchObject({ expiredRoots: 1, purgedRoots: 1, storageObjectsRemoved: 2, failures: [] });
  });

  it("does not purge rows when storage removal fails, so the next run retries", async () => {
    const { client, calls } = fakeClient({
      roots: [{ user_id: "u1", root_id: "r1", kind: "note", deleted_at: "2026-12-01T00:00:00Z" }],
      paths: { r1: ["u1/n/a"] },
      removeError: "storage unavailable",
    });
    const summary = await runCleanup(client, NOW);
    expect(calls.some((c) => c.fn === "purge_trash_root")).toBe(false);
    expect(summary.purgedRoots).toBe(0);
    expect(summary.failures).toEqual([{ root_id: "r1", step: "remove_storage", message: "storage unavailable" }]);
  });

  it("keeps going after one root fails", async () => {
    const { client } = fakeClient({
      roots: [
        { user_id: "u1", root_id: "r1", kind: "note", deleted_at: "2026-12-01T00:00:00Z" },
        { user_id: "u1", root_id: "r2", kind: "note", deleted_at: "2026-12-02T00:00:00Z" },
      ],
      purgeError: "boom",
    });
    const summary = await runCleanup(client, NOW);
    expect(summary.failures).toHaveLength(2);
    expect(summary.expiredRoots).toBe(2);
  });

  it("is idempotent: a second run with nothing expired does nothing destructive", async () => {
    const { client, calls } = fakeClient({});
    await runCleanup(client, NOW);
    await runCleanup(client, NOW);
    expect(calls.filter((c) => c.fn === "purge_trash_root")).toHaveLength(0);
  });
});
