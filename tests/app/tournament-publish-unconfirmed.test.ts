import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../helpers/filtering-db';

/** "Publish now" on a fixture must not re-send a post whose send is unconfirmed. */

const context = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: async () => context.value }));
vi.mock('@/lib/tournament/queries', () => ({
  getTournamentById: async () => ({ id: 't-1', sport: 'football' }),
  getFixtureById: async () => ({ id: 'f-1' }),
}));

vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: async () => [] }));
vi.mock('@/lib/publishing/dispatch', () => ({ dispatchToQStash: vi.fn() }));

import { publishNowFixture } from '@/app/actions/tournament';

describe('publishNowFixture', () => {
  it.each(['uncertain', 'failed'])('leaves a %s unconfirmed job alone', async (status) => {
    const db = filteringDb({
      content_items: [
        {
          id: 'content-1', account_id: 'acc-1', status: 'publishing', placement: 'feed', platform: 'facebook',
          deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: 'content-1' }],
      publish_jobs: [{ id: 'job-1', content_item_id: 'content-1', status, error_code: 'SEND_UNCONFIRMED' }],
    });
    context.value = { supabase: db.client, accountId: 'acc-1' };

    const result = await publishNowFixture('t-1', 'f-1');

    // It reached the job check, and says the question has to be answered first.
    expect(result).toEqual({ success: false, error: expect.stringContaining('could not confirm whether this post went out') });
    expect(db.tables.publish_jobs).toEqual([expect.objectContaining({ status })]);
    expect(db.tables.content_items![0]!.status).toBe('publishing');
  });

  it('does not send again a post the owner chose to leave', async () => {
    const db = filteringDb({
      content_items: [
        {
          id: 'content-1', account_id: 'acc-1', status: 'failed', placement: 'feed', platform: 'facebook',
          deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: 'content-1' }],
      publish_jobs: [{ id: 'job-1', content_item_id: 'content-1', status: 'failed', error_code: 'SEND_UNCONFIRMED_LEFT' }],
    });
    context.value = { supabase: db.client, accountId: 'acc-1' };

    await publishNowFixture('t-1', 'f-1');

    expect(db.tables.publish_jobs).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(db.tables.content_items![0]!.status).toBe('failed');
  });

  it('re-arms the job already waiting, not an older failed one beside it', async () => {
    const db = filteringDb({
      content_items: [
        {
          id: 'content-1', account_id: 'acc-1', status: 'scheduled', placement: 'feed', platform: 'facebook',
          deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: 'content-1' }],
      // Newest first, as the query orders them.
      publish_jobs: [
        { id: 'old', content_item_id: 'content-1', status: 'failed', error_code: null },
        { id: 'waiting', content_item_id: 'content-1', status: 'queued', error_code: null },
      ],
    });
    context.value = { supabase: db.client, accountId: 'acc-1' };

    expect(await publishNowFixture('t-1', 'f-1')).toEqual({ success: true, enqueuedCount: 1 });

    expect(db.tables.publish_jobs).toEqual([
      expect.objectContaining({ id: 'old', status: 'failed' }),
      expect.objectContaining({ id: 'waiting', status: 'queued', variant_id: 'variant-1' }),
    ]);
  });
});
