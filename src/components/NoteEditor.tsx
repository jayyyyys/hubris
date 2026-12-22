"use client";

import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useRef } from "react";
import type { DocJson, Note } from "@/lib/domain/types";
import { useWorkspace } from "./WorkspaceProvider";

const SAVE_DELAY_MS = 400;

/**
 * Rich-text body of one notepage. Typing is saved to the local database a moment after you pause,
 * and always when focus leaves the note or the app is hidden. Markdown shortcuts (# , - , **bold**)
 * are built in. Changes arriving from sync are applied only when you have nothing unsaved here.
 */
export function NoteEditor({ note, autoFocus }: { note: Note; autoFocus: boolean }) {
  const { repo } = useWorkspace();
  const lastSaved = useRef(JSON.stringify(note.content));
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = useCallback(
    async (editor: Editor) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (!dirty.current) return;
      dirty.current = false;
      const json = editor.getJSON() as DocJson;
      lastSaved.current = JSON.stringify(json);
      try {
        await repo.updateNoteContent(note.id, json);
      } catch (e) {
        dirty.current = true; // keep the text and try again on the next change
        console.error("Saving note failed", e);
      }
    },
    [repo, note.id],
  );

  const editor = useEditor({
    extensions: [StarterKit, Placeholder.configure({ placeholder: "Start writing…" })],
    content: note.content,
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
    editorProps: { attributes: { class: "note-editor", "aria-label": "Note text", "aria-multiline": "true" } },
    onUpdate: ({ editor: ed }) => {
      dirty.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(ed), SAVE_DELAY_MS);
    },
    onBlur: ({ editor: ed }) => void save(ed),
  });

  // Never lose typing when the app is backgrounded or the note scrolls out of use.
  useEffect(() => {
    if (!editor) return;
    const flush = () => { if (document.visibilityState === "hidden") void save(editor); };
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
      void save(editor);
    };
  }, [editor, save]);

  // Show edits that arrived from another device, unless this editor has unsaved typing.
  useEffect(() => {
    if (!editor) return;
    const incoming = JSON.stringify(note.content);
    if (incoming === lastSaved.current || dirty.current) return;
    lastSaved.current = incoming;
    editor.commands.setContent(note.content, { emitUpdate: false });
  }, [note.content, editor]);

  return <EditorContent editor={editor} className="min-h-full" />;
}
