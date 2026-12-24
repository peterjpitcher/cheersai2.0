import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/supabase/service', () => mocks);

import { getAnalyticsResults } from '@/lib/analytics/queries';

const POSTED_AT = '2026-12-01T12:00:00.000Z';

/**
 * publish_jobs has no scheduled_for in production, so naming it there is an
 * error. The time lives on the content item.
 */
const ordered: string[] = [];

function analyticsDb(failure?: string) {
  ordered.length = 0;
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
                  reach: 100,
                  engagement_count: 50,
                  publish_jobs: { content_item_id: 'c1', content_items: { content_type: 'event', scheduled_for: POSTED_AT } },
                },
              ],
              error: null,
            };
        const chain = {
          eq: () => chain,
          gte: () => chain,
          lte: () => chain,
          order: (column: string) => {
            ordered.push(column);
            return chain;
          },
          range: () => chain,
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

    const { posts, bestTimes } = await getAnalyticsResults('acc-1', { start: '2026-11-01', end: '2026-12-31' });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ contentItemId: 'c1', contentType: 'event', scheduledFor: POSTED_AT });
    expect(bestTimes).toHaveLength(1);
    // Both reads end on the row id, so pages never repeat or miss a row.
    expect(ordered.filter((column) => column === 'id')).toHaveLength(2);
    expect(ordered.at(-1)).toBe('id');
  });

  it('throws when the read fails, rather than returning nothing', async () => {
    analyticsDb('connection lost');

    await expect(getAnalyticsResults('acc-1', { start: '2026-11-01', end: '2026-12-31' })).rejects.toThrow('Could not read');
  });
});
