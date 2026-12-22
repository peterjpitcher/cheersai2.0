import type { ReactElement } from 'react';

import type { Metadata } from 'next';

import { PageHeader } from '@/components/layout/PageHeader';
import { BoardChooser } from '@/features/connections/board-chooser';
import { ownedBrandIds } from '@/lib/auth/roles';
import { requireAuthContext } from '@/lib/auth/server';
import { brandHasPinterest } from '@/lib/connections/pinterest-access';
import { readPinterestBoardChoice } from '@/lib/connections/pinterest-choice';
import {
  PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES,
  type PinterestBoardChooserState,
} from '@/lib/connections/pinterest-messages';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

export const metadata: Metadata = {
  title: 'Choose your board | Cheers',
  robots: { index: false, follow: false },
  // The choice reference is in this page's address: never send it to another site.
  referrer: 'same-origin',
};

export const dynamic = 'force-dynamic';

interface ChooseBoardProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** The Pinterest default board chooser, reached from the OAuth callback. Tokens stay on the server. */
export default async function ChooseBoard({ searchParams }: ChooseBoardProps): Promise<ReactElement> {
  const ctx = await requireAuthContext();
  const params = await searchParams;
  const token = typeof params.choice === 'string' ? params.choice : '';

  const result = await readPinterestBoardChoice(createServiceSupabaseClient(), {
    token,
    userId: ctx.user.id,
    ownedAccountIds: ownedBrandIds(ctx),
  });

  const state: PinterestBoardChooserState =
    result.ok && brandHasPinterest(ctx, result.choice.payload.accountId)
      ? {
          kind: 'choose',
          token,
          incomplete: result.choice.payload.incomplete,
          options: result.choice.payload.boards.map((board) => ({
            id: board.id,
            name: board.name,
            connectedNow: board.id === result.choice.payload.currentBoardId,
          })),
        }
      : { kind: 'unavailable', message: PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES[result.ok ? 'not_found' : result.reason] };

  return (
    <div className="flex h-full flex-col gap-6 font-sans">
      <PageHeader title="Choose your board" />
      <section
        className="max-w-2xl rounded-xl p-4 md:p-6"
        style={{ backgroundColor: 'var(--c-card)', border: '1px solid var(--c-line)', boxShadow: 'var(--sh-sm)' }}
      >
        <BoardChooser state={state} />
      </section>
    </div>
  );
}
