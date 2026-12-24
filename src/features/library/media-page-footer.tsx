import type { MediaPagesState } from "@/features/library/use-media-pages";

/** How much of the library is on screen, the way to see more, and any failure. */
export function MediaPageFooter({ pages, shown }: { pages: MediaPagesState; shown: number }): React.JSX.Element {
  const buttonClass =
    "min-h-11 rounded-[var(--r-md)] border border-[var(--c-line)] bg-[var(--c-card)] px-4 text-[13px] font-semibold text-[var(--c-ink-2)] disabled:opacity-60";

  return (
    <div className="flex flex-col items-center gap-2 text-[13px] text-[var(--c-ink-3)]">
      {pages.error ? (
        <>
          <p role="alert" className="text-[var(--c-claret)]">
            {pages.error}
          </p>
          <button type="button" className={buttonClass} onClick={pages.retry}>
            Try again
          </button>
        </>
      ) : pages.isLoading ? (
        <p>Loading pictures...</p>
      ) : (
        <>
          {pages.total !== null && pages.total > 0 ? (
            <p>
              Showing {Math.min(shown, pages.total)} of {pages.total}
            </p>
          ) : null}
          {pages.hasMore ? (
            <button type="button" className={buttonClass} onClick={pages.loadMore}>
              Load more
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
