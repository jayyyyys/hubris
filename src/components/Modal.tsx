"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A native <dialog>: focus is trapped, Esc closes it, and the page behind is inert. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="m-auto w-[min(92vw,26rem)] rounded-2xl border-0 bg-desk p-0 text-ink shadow-2xl backdrop:bg-black/30"
    >
      <div className="p-5">
        <h2 className="m-0 mb-3 text-lg font-semibold leading-7">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
