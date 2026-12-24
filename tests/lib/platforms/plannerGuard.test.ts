import { beforeEach, describe, expect, it, vi } from 'vitest';

import { approveDraftContent, updatePlannerContentSchedule } from '@/app/(app)/planner/actions';

/**
 * A LinkedIn or Pinterest row of a brand with the switch off: the planner must
 * leave it alone, with no status change, no publish job and no thrown error.
 */

const CONTENT_ID = '0b6f5f4e-1c2d-4a3b-9e8f-7a6b5c4d3e2f';

const state = vi.hoisted(() => ({ row: {} as Record<string, unknown>, writes: [] as string[] }));
const enqueueMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    accountId: 'account-1',
    supabase: {
      from: (table: string) => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          update: () => {
            state.writes.push(`update ${table}`);
            return builder;
          },
          insert: () => {
            state.writes.push(`insert ${table}`);
            return builder;
          },
          in: () => builder,
          is: () => builder,
          returns: () => builder,
          maybeSingle: async () => ({ data: state.row, error: null }),
          then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return builder;
      },
    },
  }),
}));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: enqueueMock }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe('planner actions on a platform that cannot be published', () => {
  beforeEach(() => {
    state.writes.length = 0;
    enqueueMock.mockReset();
    state.row = {
      id: CONTENT_ID,
      status: 'draft',
      placement: 'feed',
      platform: 'linkedin',
      campaign_id: null,
      account_id: 'account-1',
      prompt_context: null,
      scheduled_for: null,
    };
  });

  it('does not approve it', async () => {
    await expect(approveDraftContent({ contentId: CONTENT_ID })).resolves.toEqual({ status: 'draft', scheduledFor: null });
    expect(state.writes).toEqual([]);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('does not schedule it', async () => {
    state.row.platform = 'pinterest';
    await expect(updatePlannerContentSchedule({ contentId: CONTENT_ID, date: '2099-01-05', time: '11:00' })).resolves.toEqual({
      error: 'This platform cannot be scheduled yet.',
    });
    expect(state.writes).toEqual([]);
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});
