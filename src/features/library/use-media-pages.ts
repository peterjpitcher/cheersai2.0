"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { loadMediaPage } from "@/app/(app)/library/actions";
import type { MediaAssetSummary, MediaCursor, MediaFilter } from "@/lib/library/data";

export const LOAD_FAILED = "We could not load your pictures. Please try again.";

export interface MediaPagesState {
  /** Pictures matching the filter, or null until the server has said. */
  total: number | null;
  tags: string[];
  hasMore: boolean;
  isLoading: boolean;
  error: string | null;
  loadMore: () => void;
  /** After a failure: ask for the same page again. */
  retry: () => void;
  /** Keep the count right when pictures are added or removed on screen. */
  adjustTotal: (by: number) => void;
}

interface UseMediaPagesOptions {
  filter: MediaFilter;
  /** What the server already rendered for the empty filter. */
  initial?: { total: number; nextCursor: MediaCursor | null; tags: string[] };
  /** Takes a page and says how many of its pictures were not already held. */
  onRows: (rows: MediaAssetSummary[], options: { replace: boolean }) => number;
}

/** Walks the library on the server, a page at a time, for one filter. */
export function useMediaPages({ filter, initial, onRows }: UseMediaPagesOptions): MediaPagesState {
  const [total, setTotal] = useState<number | null>(initial?.total ?? null);
  const [cursor, setCursor] = useState<MediaCursor | null>(initial?.nextCursor ?? null);
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  const [isLoading, setIsLoading] = useState(false);
  const [failed, setFailed] = useState<"first" | "more" | null>(null);
  const latest = useRef(0);
  const onRowsRef = useRef(onRows);
  useLayoutEffect(() => {
    onRowsRef.current = onRows;
  });
  const filterKey = JSON.stringify(filter);
  const skipFirst = useRef(Boolean(initial) && filterKey === "{}");

  const fetchFrom = useCallback(
    async (from: MediaCursor | null, replace: boolean) => {
      const request = ++latest.current;
      setIsLoading(true);
      setFailed(null);
      try {
        let next = from;
        // A page may hold only pictures the screen already has; carry on until one is new.
        for (;;) {
          const page = await loadMediaPage({ filter: JSON.parse(filterKey) as MediaFilter, cursor: next });
          if (request !== latest.current) return;
          const added = onRowsRef.current(page.items, { replace });
          setTotal(page.total);
          if (page.availableTags) setTags(page.availableTags);
          next = page.nextCursor;
          setCursor(next);
          if (added > 0 || !next || !from) break;
        }
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        if (request === latest.current) setFailed(from ? "more" : "first");
      } finally {
        if (request === latest.current) setIsLoading(false);
      }
    },
    [filterKey],
  );

  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    setCursor(null);
    void fetchFrom(null, true);
  }, [fetchFrom]);

  return {
    total,
    tags,
    hasMore: Boolean(cursor),
    isLoading,
    error: failed ? LOAD_FAILED : null,
    loadMore: () => void fetchFrom(cursor, false),
    retry: () => void fetchFrom(failed === "more" ? cursor : null, failed !== "more"),
    adjustTotal: (by) => setTotal((current) => (current === null ? current : Math.max(0, current + by))),
  };
}

/** Sent on the window with the pictures just shown again, for the grid to put back. */
export const MEDIA_RESTORED = "library:media-restored";
