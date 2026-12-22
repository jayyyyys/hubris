import { describe, expect, it } from "vitest";
import { deriveTitle, docToPlainText } from "./titles";
import type { DocJson } from "./types";

const doc = (...blocks: NonNullable<DocJson["content"]>): DocJson => ({ type: "doc", content: blocks });
const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

describe("docToPlainText", () => {
  it("puts each block on its own line", () => {
    expect(docToPlainText(doc(p("Hello"), p("World")))).toBe("Hello\nWorld");
  });
  it("handles nested lists, hard breaks and an empty doc", () => {
    const list = { type: "bulletList", content: [{ type: "listItem", content: [p("one")] }, { type: "listItem", content: [p("two")] }] };
    expect(docToPlainText(doc(list))).toBe("one\ntwo");
    expect(docToPlainText(doc({ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "b" }] }))).toBe("a\nb");
    expect(docToPlainText(doc())).toBe("");
    expect(docToPlainText(null)).toBe("");
  });
});

describe("deriveTitle", () => {
  it("uses the first non-empty line", () => {
    expect(deriveTitle("\n\nGrocery list\nmilk")).toBe("Grocery list");
  });
  it("strips Markdown markers", () => {
    expect(deriveTitle("## Weekly review")).toBe("Weekly review");
    expect(deriveTitle("- [ ] buy **milk**")).toBe("buy milk");
    expect(deriveTitle("1. First step")).toBe("First step");
  });
  it("keeps the default for empty or marker-only notes", () => {
    expect(deriveTitle("")).toBe("Untitled Note");
    expect(deriveTitle("   \n  ")).toBe("Untitled Note");
    expect(deriveTitle("##  ")).toBe("Untitled Note");
  });
  it("truncates very long first lines", () => {
    const t = deriveTitle("x".repeat(200));
    expect(t.length).toBe(80);
    expect(t.endsWith("…")).toBe(true);
  });
});
