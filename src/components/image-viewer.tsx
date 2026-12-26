"use client";

import { useEffect, useRef } from "react";

/** Full-size photo over the page. Mount it to open, `onClose` to unmount. */
export function ImageViewer({ src, caption, onClose }: { src: string; caption: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto max-h-[95vh] max-w-[95vw] border-0 bg-slate-950 p-3 text-white backdrop:bg-black/80 no-print"
    >
      <div className="flex flex-col items-center gap-2">
        <div className="flex w-full items-center justify-between gap-4 text-[12px] mono">
          <span>{caption}</span>
          <button type="button" onClick={onClose} className="cursor-pointer px-2 py-1 font-bold" aria-label="Close image">Close ✕</button>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={caption} className="max-h-[85vh] max-w-[90vw] object-contain" />
      </div>
    </dialog>
  );
}
