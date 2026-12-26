"use client";

import { useState } from "react";
import { parseImages } from "@/lib/attachments";
import { ImageViewer } from "@/components/image-viewer";

/** Small contract photos on a report header, with a full-size viewer. */
export function ContractImageGallery({ value, contractNo }: { value: string | null | undefined; contractNo: string }) {
  const images = parseImages(value);
  const [active, setActive] = useState<number | null>(null);

  if (!images.length) return null;

  return (
    <div className="flex flex-wrap items-center justify-end gap-1 print:gap-0.5" aria-label={`Images for contract ${contractNo}`}>
      {images.map((src, i) => (
        <button
          key={i}
          type="button"
          onClick={() => setActive(i)}
          className="cursor-pointer border border-white/70 focus-visible:outline-2 focus-visible:outline-white"
          title={`View contract image ${i + 1} of ${images.length}`}
          aria-label={`View contract image ${i + 1} of ${images.length}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={`${contractNo} image ${i + 1}`} className="h-9 w-9 object-cover print:h-7 print:w-7" />
        </button>
      ))}
      {active != null && (
        <ImageViewer src={images[active]} caption={`${contractNo} · Image ${active + 1} of ${images.length}`} onClose={() => setActive(null)} />
      )}
    </div>
  );
}
