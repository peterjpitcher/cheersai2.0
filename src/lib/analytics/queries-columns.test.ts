import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/supabase/service', () => mocks);

import { getBestDayTimeSlots, getPostAnalytics } from '@/lib/analytics/queries';

const POSTED_AT = '2026-12-01T12:00:00.000Z';

/**
 * publish_jobs has no scheduled_for in production, so naming it there is an
 * error. The time lives on the content item.
 */
function analyticsDb(failure?: string) {
  mocks.createServiceSupabaseClient.mockReturnValue({
    from: () => ({
      select: (columns: string) => {
        const onJob = columns.replace(/content_items\([^)]*\)/g, '').includes('scheduled_for');
        const message = failure ?? (onJob ? 'column publish_jobs.scheduled_for does not exist' : null);
        const result = message
          ? { data: null, error: { message } }
          : {
              data: [
                {
                  publish_job_id: 'job-1',
                  platform: 'facebook',
                  engagement_rate: 0.5,
                  publish_jobs: { content_item_id: 'c1', content_items: { content_type: 'event', scheduled_for: POSTED_AT } },
                },
              ],
              error: null,
            };
        const chain = {
          eq: () => chain,
          gte: () => chain,
          lte: () => chain,
          returns: () => Promise.resolve(result),
        };
        return chain;
      },
    }),
  });
}

describe('analytics queries', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists posts with the time on the content item', async () => {
    analyticsDb();

    const posts = await getPostAnalytics('acc-1', { start: '2026-11-01', end: '2026-12-31' });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ contentItemId: 'c1', contentType: 'event', scheduledFor: POSTED_AT });
    await expect(getBestDayTimeSlots('acc-1')).resolves.toHaveLength(1);
  });

  it('throws when the read fails, rather than returning nothing', async () => {
    analyticsDb('connection lost');

    await expect(getPostAnalytics('acc-1', { start: '2026-11-01', end: '2026-12-31' })).rejects.toThrow('connection lost');
    await expect(getBestDayTimeSlots('acc-1')).rejects.toThrow('connection lost');
  });
});
