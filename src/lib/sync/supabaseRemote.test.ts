import { describe, expect, it } from "vitest";
import { mapError } from "./supabaseRemote";

describe("mapError", () => {
  it("treats missing connectivity as retryable", () => {
    expect(mapError({ message: "TypeError: Failed to fetch", code: "" }).kind).toBe("network");
    expect(mapError({ message: "Load failed" }).kind).toBe("network");
    expect(mapError({ message: "upstream", code: "", status: 503 }).kind).toBe("network");
  });
  it("recognises an expired session", () => {
    expect(mapError({ message: "JWT expired", code: "PGRST301" }).kind).toBe("auth");
    expect(mapError({ message: "nope", code: "42501", status: 401 }).kind).toBe("auth");
  });
  it("treats database refusals as rejections and keeps the code", () => {
    const e = mapError({ message: "check constraint", code: "23514" });
    expect(e).toMatchObject({ kind: "rejected", code: "23514" });
    expect(mapError({ message: "not found", code: "P0002" }).code).toBe("P0002");
  });
});
