import { DEFAULT_NOTE_TITLE, type DocNode } from "./types";

const BLOCK_TYPES = new Set([
  "paragraph", "heading", "blockquote", "listItem", "taskItem", "bulletList", "orderedList",
  "taskList", "codeBlock", "table", "tableRow", "tableCell", "tableHeader", "horizontalRule",
]);

/** Flatten a TipTap document to plain text, one block per line. Used for previews and titles. */
export function docToPlainText(doc: DocNode | null | undefined): string {
  const out: string[] = [];
  let line = "";
  const flush = () => {
    out.push(line);
    line = "";
  };
  const walk = (node: DocNode) => {
    if (node.type === "text") line += node.text ?? "";
    else if (node.type === "hardBreak") flush();
    node.content?.forEach(walk);
    if (BLOCK_TYPES.has(node.type) && line !== "") flush();
  };
  if (doc) walk(doc);
  if (line !== "") flush();
  return out.join("\n");
}

/** Title suggested by the first non-empty line, with Markdown markers stripped. */
export function deriveTitle(plainText: string): string {
  const first = plainText.split("\n").find((l) => l.trim() !== "");
  if (!first) return DEFAULT_NOTE_TITLE;
  const cleaned = first
    .replace(/^\s*(#{1,6}\s+|>\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/[*_~`]+/g, "")
    .trim();
  if (cleaned === "") return DEFAULT_NOTE_TITLE;
  return cleaned.length > 80 ? `${cleaned.slice(0, 79).trimEnd()}…` : cleaned;
}
