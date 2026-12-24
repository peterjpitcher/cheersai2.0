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

vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: vi.fn(async () => []) }));
vi.mock('@/lib/publishing/dispatch', () => ({ dispatchToQStash: vi.fn() }));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
// The planner's own publish-now path does the sending.
vi.mock('@/lib/billing/entitlement-server', () => ({
  assertEntitled: vi.fn(),
  requireEntitledContext: async () => ({ ...(context.value as object), features: {} }),
}));

import { publishNowFixture } from '@/app/actions/tournament';
import { getPublishReadinessIssues } from '@/lib/publishing/preflight';
import { enqueueAndDispatch } from '@/lib/publishing/queue';

const ID = '11111111-1111-4111-8111-111111111111';

describe('publishNowFixture', () => {
  it.each(['uncertain', 'failed'])('leaves a %s unconfirmed job alone', async (status) => {
    const db = filteringDb({
      content_items: [
        {
          id: ID, account_id: 'acc-1', status: 'publishing', placement: 'feed', platform: 'facebook',
          deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: ID }],
      publish_jobs: [{ id: 'job-1', content_item_id: ID, status, error_code: 'SEND_UNCONFIRMED' }],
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
          id: ID, account_id: 'acc-1', status: 'failed', placement: 'feed', platform: 'facebook',
          deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: ID }],
      publish_jobs: [{ id: 'job-1', content_item_id: ID, status: 'failed', error_code: 'SEND_UNCONFIRMED_LEFT' }],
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
          id: ID, account_id: 'acc-1', status: 'scheduled', scheduled_for: '2027-01-01T12:00:00Z', placement: 'feed', platform: 'facebook',
          deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: ID }],
      // Newest first, as the query orders them.
      publish_jobs: [
        { id: 'old', content_item_id: ID, status: 'failed', error_code: null },
        { id: 'waiting', content_item_id: ID, status: 'queued', error_code: null },
      ],
    });
    context.value = { supabase: db.client, accountId: 'acc-1' };

    expect(await publishNowFixture('t-1', 'f-1')).toEqual({ success: true, enqueuedCount: 1 });

    expect(db.tables.publish_jobs).toEqual([
      expect.objectContaining({ id: 'old', status: 'failed' }),
      expect.objectContaining({ id: 'waiting', status: 'queued', next_attempt_at: expect.any(String) }),
    ]);
  });

  it.each([
    ['sends a late draft as the planner would: moved to now, then approved', [] as Array<{ code: string; message: string }>],
    ['sends nothing when the readiness check refuses it', [{ code: 'media_missing', message: 'Add a picture.' }]],
  ])('%s', async (_name, issues) => {
    vi.mocked(enqueueAndDispatch).mockClear();
    vi.mocked(getPublishReadinessIssues).mockResolvedValue(issues);
    const db = filteringDb({
      content_items: [
        {
          id: ID, account_id: 'acc-1', status: 'draft', placement: 'story', platform: 'facebook', deleted_at: null,
          scheduled_for: '2020-01-01T12:00:00Z', prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: ID }],
      publish_jobs: [],
      accounts: [{ id: 'acc-1', timezone: 'Europe/London' }],
    });
    context.value = { supabase: db.client, accountId: 'acc-1' };

    const result = await publishNowFixture('t-1', 'f-1');

    if (issues.length) {
      expect(result).toEqual({ success: false, error: 'Nothing was sent. Facebook story: Add a picture.' });
      expect(db.tables.content_items![0]!.status).toBe('draft');
      expect(enqueueAndDispatch).not.toHaveBeenCalled();
    } else {
      expect(result).toEqual({ success: true, enqueuedCount: 1 });
      expect(db.tables.content_items![0]!.status).toBe('scheduled');
      expect(Date.parse(String(db.tables.content_items![0]!.scheduled_for))).toBeGreaterThan(Date.now() - 1000);
      expect(enqueueAndDispatch).toHaveBeenCalledWith(expect.objectContaining({ contentItemId: ID, placement: 'story' }));
    }
  });

  it('says the time when the planner gives a feed post a later one', async () => {
    vi.mocked(getPublishReadinessIssues).mockResolvedValue([]);
    const post = (id: string, over: Record<string, unknown>) => ({
      id, account_id: 'acc-1', status: 'draft', placement: 'feed', platform: 'facebook', deleted_at: null,
      scheduled_for: '2020-01-01T12:00:00Z', prompt_context: {}, ...over,
    });
    const soon = (minutes: number) => new Date(Math.floor(Date.now() / 60_000 + minutes) * 60_000).toISOString();
    const db = filteringDb({
      content_items: [
        post(ID, { prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' } }),
        // Other feed posts already hold the next few minutes.
        ...[0, 1, 2].map((minutes) => post(`other-${minutes}`, { status: 'scheduled', scheduled_for: soon(minutes) })),
      ],
      content_variants: [{ id: 'variant-1', content_item_id: ID }],
      publish_jobs: [],
      accounts: [{ id: 'acc-1', timezone: 'Europe/London' }],
    });
    context.value = { supabase: db.client, accountId: 'acc-1' };

    const result = await publishNowFixture('t-1', 'f-1');

    expect(result).toMatchObject({ success: true, notice: expect.stringMatching(/^Facebook post will go at \d\d:\d\d, the next free time\.$/) });
  });
});
