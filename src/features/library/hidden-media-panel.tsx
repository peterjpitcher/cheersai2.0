'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { listHiddenMediaAssets, unhideMediaAssets } from '@/app/(app)/library/actions';
import { Button } from '@/components/ui/button';
import { MEDIA_RESTORED } from '@/features/library/use-media-pages';
import type { MediaAssetSummary } from '@/lib/library/data';

/** Hidden pictures, with the way back. Loaded only when asked for. */
export function HiddenMediaPanel(): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<MediaAssetSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const load = (): void => {
    startTransition(async () => {
      try {
        setItems(await listHiddenMediaAssets());
        setError(null);
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        setError('Hidden media could not be loaded. Please try again.');
      }
    });
  };

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next) load();
  };

  const show = (assetId: string): void => {
    startTransition(async () => {
      try {
        const { shownIds } = await unhideMediaAssets({ assetIds: [assetId] });
        window.dispatchEvent(
          new CustomEvent(MEDIA_RESTORED, { detail: (items ?? []).filter((item) => shownIds.includes(item.id)) }),
        );
        setItems((current) => (current ?? []).filter((item) => !shownIds.includes(item.id)));
        setError(shownIds.length ? null : 'That picture could not be found. Please refresh the page.');
        if (!shownIds.length) router.refresh();
      } catch {
        setError('That picture could not be shown again. Please try again.');
        router.refresh();
      }
    });
  };

  return (
    <section className="mt-6 space-y-3">
      <Button type="button" variant="secondary" size="md" className="max-md:min-h-11" aria-expanded={open} onClick={toggle}>
        {open ? 'Close hidden media' : 'Show hidden media'}
      </Button>
      {open ? (
        <>
          {error ? (
            <p role="alert" className="text-[13px] text-[var(--c-claret)]">
              {error}
            </p>
          ) : null}
          {items === null ? (
            error ? null : <p className="text-[13px] text-[var(--c-ink-3)]">Loading...</p>
          ) : items.length === 0 ? (
            <p className="text-[13px] text-[var(--c-ink-3)]">Nothing is hidden.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {items.map((item) => (
                <li key={item.id} className="space-y-2 rounded-[var(--r-lg)] border border-[var(--c-line)] bg-[var(--c-card)] p-2">
                  {item.previewUrl && item.mediaType === 'image' ? (
                    // A signed link, so next/image has nothing of its own to cache.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.thumbnailUrl ?? item.previewUrl} alt="" loading="lazy" className="aspect-square w-full rounded-md object-cover" />
                  ) : (
                    <div className="flex aspect-square w-full items-center justify-center rounded-md bg-[var(--c-paper-2)] text-[12px] text-[var(--c-ink-3)]">
                      No preview
                    </div>
                  )}
                  <p className="break-words text-[12px] text-[var(--c-ink)]">{item.fileName}</p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    className="w-full max-md:min-h-11"
                    disabled={isPending}
                    onClick={() => show(item.id)}
                  >
                    Show again
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </section>
  );
}
