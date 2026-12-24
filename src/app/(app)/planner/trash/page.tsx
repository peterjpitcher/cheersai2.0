import type { Metadata } from 'next';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';

import {
  PermanentlyDeleteAllTrashButton,
  PermanentlyDeleteContentButton,
  RestoreContentButton,
} from '@/features/planner/restore-content-button';
import { SavedPostRow } from '@/features/planner/saved-post-row';
import { requireAuthContext } from '@/lib/auth/server';
import { TRASH_RETENTION_DAYS } from '@/lib/content/trash-retention';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { loadTrash } from '@/lib/planner/trash';
import { formatUkShortDate, formatUkShortDateTime } from '@/lib/utils/date';

export const metadata: Metadata = { title: 'Trash | Cheers' };

/** Deleted posts: restore them, or remove them for good. */
export default async function TrashPage(): Promise<React.JSX.Element> {
  const { supabase, accountId } = await requireAuthContext();

  let trash: Awaited<ReturnType<typeof loadTrash>> | null = null;
  try {
    trash = await loadTrash(supabase, accountId);
  } catch (error) {
    unstable_rethrow(error);
    createLogger('planner').error('Trash could not be loaded', toLoggableError(error), { accountId });
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
      <Link href="/planner" className="inline-flex min-h-11 items-center text-[14px] underline" style={{ color: 'var(--c-ink-2)' }}>
        Back to planner
      </Link>
      <div>
        <h1 className="text-[22px] font-semibold" style={{ color: 'var(--c-ink)' }}>Trash</h1>
        <p className="mt-1 text-[14px]" style={{ color: 'var(--c-ink-2)' }}>
          Deleted posts can be restored for {TRASH_RETENTION_DAYS} days, then they are removed for good. Posts already
          sent are never removed.
        </p>
      </div>

      {trash === null ? (
        <p role="alert" className="rounded-lg border p-4 text-[14px]" style={{ borderColor: 'var(--c-claret)', color: 'var(--c-claret)' }}>
          Trash could not be loaded. Refresh the page to try again.
        </p>
      ) : trash.items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-[14px]" style={{ borderColor: 'var(--c-line)', color: 'var(--c-ink-3)' }}>
          Trash is empty.
        </p>
      ) : (
        <>
          <ul className="divide-y rounded-lg border" style={{ borderColor: 'var(--c-line)', backgroundColor: 'var(--c-card)' }}>
            {trash.items.map((item) => (
              <SavedPostRow
                key={item.id}
                imageUrl={item.imageUrl}
                title={item.title}
                details={[
                  [item.platformLabel ?? 'Unfinished draft', item.placement === 'story' ? 'story' : null].filter(Boolean).join(' '),
                  item.plannedFor ? `Planned for ${formatUkShortDateTime(item.plannedFor)}` : 'No time chosen',
                  `Removed on ${formatUkShortDate(item.removedAt)}`,
                  item.sent
                    ? `Already sent: it stays on ${item.platformLabel ?? 'the platform'}. Deleting only hid it here.`
                    : item.keptUntil
                      ? `Removed for good from ${formatUkShortDate(item.keptUntil)}`
                      : null,
                ]}
              >
                <RestoreContentButton
                  contentId={item.id}
                  restoredMessage={item.platform ? 'The post is back in your planner.' : 'The draft is back in Drafts.'}
                />
                {item.sent ? null : <PermanentlyDeleteContentButton contentId={item.id} />}
              </SavedPostRow>
            ))}
          </ul>
          {trash.truncated ? (
            <p className="text-[13px]" style={{ color: 'var(--c-ink-3)' }}>
              Showing the {trash.items.length} most recently removed.
            </p>
          ) : null}
          {trash.items.some((item) => !item.sent) ? <PermanentlyDeleteAllTrashButton /> : null}
        </>
      )}
    </div>
  );
}
