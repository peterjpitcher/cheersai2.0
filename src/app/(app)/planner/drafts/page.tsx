import type { Metadata } from 'next';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';

import { Button, buttonVariants } from '@/components/ui/button';
import { DeleteContentButton } from '@/features/planner/delete-content-button';
import { SavedPostRow } from '@/features/planner/saved-post-row';
import { requireAuthContext } from '@/lib/auth/server';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { loadDrafts } from '@/lib/planner/trash';
import { cn } from '@/lib/utils';
import { formatUkShortDateTime } from '@/lib/utils/date';

export const metadata: Metadata = { title: 'Drafts | Cheers' };

/** Every saved draft, to carry on with or delete. */
export default async function DraftsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const justSaved = (await searchParams)?.saved === '1';
  const { supabase, accountId } = await requireAuthContext();

  let drafts: Awaited<ReturnType<typeof loadDrafts>> | null = null;
  try {
    drafts = await loadDrafts(supabase, accountId);
  } catch (error) {
    unstable_rethrow(error);
    createLogger('planner').error('Drafts could not be loaded', toLoggableError(error), { accountId });
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
      <Link href="/planner" className="inline-flex min-h-11 items-center text-[14px] underline" style={{ color: 'var(--c-ink-2)' }}>
        Back to planner
      </Link>
      <div>
        <h1 className="text-[22px] font-semibold" style={{ color: 'var(--c-ink)' }}>Drafts</h1>
        <p className="mt-1 text-[14px]" style={{ color: 'var(--c-ink-2)' }}>
          Nothing here will be posted until you schedule it.
        </p>
      </div>

      {justSaved ? (
        <p role="status" className="rounded-lg border p-4 text-[14px]" style={{ borderColor: 'var(--c-line-2)', color: 'var(--c-ink)' }}>
          Your draft is saved. Carry on with it here whenever you like.
        </p>
      ) : null}

      {drafts === null ? (
        <p role="alert" className="rounded-lg border p-4 text-[14px]" style={{ borderColor: 'var(--c-claret)', color: 'var(--c-claret)' }}>
          Your drafts could not be loaded. Refresh the page to try again.
        </p>
      ) : drafts.items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-[14px]" style={{ borderColor: 'var(--c-line)', color: 'var(--c-ink-3)' }}>
          You have no drafts.
        </p>
      ) : (
        <>
          <ul className="divide-y rounded-lg border" style={{ borderColor: 'var(--c-line)', backgroundColor: 'var(--c-card)' }}>
            {drafts.items.map((item) => (
              <SavedPostRow
                key={item.id}
                imageUrl={item.imageUrl}
                title={item.title}
                details={[
                  item.platformLabel,
                  item.plannedFor ? `Planned for ${formatUkShortDateTime(item.plannedFor)}` : null,
                  `Saved ${formatUkShortDateTime(item.savedAt)}`,
                ]}
              >
                <Button asChild variant="primary" size="md" className="max-md:min-h-11">
                  <Link href={item.unfinished ? `/create?draft=${item.id}` : `/planner/${item.id}`}>
                    {item.unfinished ? 'Carry on' : 'Open'}
                  </Link>
                </Button>
                <DeleteContentButton
                  contentId={item.id}
                  noun="draft"
                  className={cn(buttonVariants({ variant: 'danger', size: 'md' }), 'max-md:min-h-11')}
                />
              </SavedPostRow>
            ))}
          </ul>
          {drafts.truncated ? (
            <p className="text-[13px]" style={{ color: 'var(--c-ink-3)' }}>
              Showing the {drafts.items.length} most recently saved.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
