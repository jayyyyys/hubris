export type View =
  | { kind: "home" }
  | { kind: "folder"; id: string; focusNoteId?: string }
  | { kind: "trash" }
  | { kind: "device" };

export type Navigate = (view: View) => void;

const key = (userId: string) => `notepad:view:${userId}`;

/** Remember where the user was so the next launch can pick up there (the Home button always works). */
export function saveView(userId: string, view: View): void {
  try {
    localStorage.setItem(key(userId), JSON.stringify(view.kind === "folder" ? { kind: "folder", id: view.id } : view));
  } catch {
    /* not critical */
  }
}

export function loadView(userId: string): View {
  try {
    const raw = localStorage.getItem(key(userId));
    if (!raw) return { kind: "home" };
    const v = JSON.parse(raw) as { kind?: string; id?: unknown };
    if (v.kind === "folder" && typeof v.id === "string") return { kind: "folder", id: v.id };
    if (v.kind === "trash") return { kind: "trash" };
  } catch {
    /* fall through */
  }
  return { kind: "home" };
}

export const COLOR_CHOICES = ["#E5857A", "#E8A33D", "#C9B037", "#7DB36B", "#5FA8A0", "#6C93C9", "#9B86C9", "#A8A49A"] as const;
