"use client";

import { useState } from "react";

import { MediaPageFooter } from "@/features/library/media-page-footer";
import { useMediaPages } from "@/features/library/use-media-pages";
import type { MediaAssetSummary, MediaFilter } from "@/lib/library/data";

interface PagedImageChoicesProps {
  selectedId?: string;
  onPick: (asset: MediaAssetSummary) => void;
  /** Offer square pictures only, as a feed ad needs. */
  squareOnly?: boolean;
}

/** Every picture that can go on an ad, a page at a time. Choosing only: no editing. */
export function PagedImageChoices({ selectedId, onPick, squareOnly = false }: PagedImageChoicesProps): React.JSX.Element {
  const [images, setImages] = useState<MediaAssetSummary[]>([]);
  const filter: MediaFilter = { type: "image", excludeTags: ["Tournament"], ...(squareOnly ? { shape: "square" } : {}) };
  const pages = useMediaPages({
    filter,
    onRows: (rows, { replace }) => {
      setImages((prev) => {
        const held = replace ? [] : prev;
        const known = new Set(held.map((asset) => asset.id));
        return [...held, ...rows.filter((asset) => !known.has(asset.id))];
      });
      return rows.length;
    },
  });

  return (
    <div className="space-y-2">
      {!images.length && !pages.isLoading && !pages.error ? (
        <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
          No images in your library yet.
        </p>
      ) : null}
      <div className="grid grid-cols-3 gap-2">
        {images.map((asset) => (
          <button
            key={asset.id}
            type="button"
            aria-pressed={selectedId === asset.id}
            onClick={() => onPick(asset)}
            className="relative aspect-square w-full overflow-hidden rounded transition-colors"
            style={{ border: selectedId === asset.id ? "2px solid var(--c-orange)" : "2px solid transparent" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={asset.thumbnailUrl ?? asset.previewUrl ?? ""}
              alt={asset.fileName}
              loading="lazy"
              className="h-full w-full object-contain"
            />
          </button>
        ))}
      </div>
      <MediaPageFooter pages={pages} shown={images.length} />
    </div>
  );
}
