"use client";

import { useState } from "react";
import { parseImages } from "@/lib/attachments";
import { ImageViewer } from "@/components/image-viewer";

/**
 * Links to a voucher's attached images (a bare data URL or a JSON array of
 * them). Each opens over the page: a new tab for a data URL needs a blob URL,
 * and phones block or lose that tab.
 */
export function ImageLinks({ value, label = "Img" }: { value: string | null | undefined; label?: string }) {
  const imgs = parseImages(value);
  const [active, setActive] = useState<number | null>(null);
  if (!imgs.length) return <span className="text-[11px] text-[var(--muted)]">—</span>;

  return (
    <span className="inline-flex gap-1">
      {imgs.map((_, i) => (
        <button
          key={i}
          type="button"
          onClick={() => setActive(i)}
          className="text-[11px] underline cursor-pointer"
          title="Open this voucher's image"
        >
          {imgs.length > 1 ? `${label} ${i + 1}` : label}
        </button>
      ))}
      {active != null && imgs[active] && (
        <ImageViewer src={imgs[active]} caption={`Image ${active + 1} of ${imgs.length}`} onClose={() => setActive(null)} />
      )}
    </span>
  );
}
