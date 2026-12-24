import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/**
 * A refusal the owner has to read is returned, never thrown: production replaces the text of a
 * thrown server action with a generic one.
 */
const state = vi.hoisted(() => ({ context: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => state.context }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => state.context }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => (state.context as { supabase: unknown }).supabase,
}));

const actions = await import('@/app/(app)/planner/actions');

const ID = '11111111-1111-4111-8111-111111111111';
const MISSING = '99999999-9999-4999-8999-999999999999';
const ASSET = '22222222-2222-4222-8222-222222222222';

function seed(post: Row = {}, extra: Record<string, Row[]> = {}) {
  const db = filteringDb({
    content_items: [{ id: ID, account_id: 'acc-1', status: 'draft', platform: 'facebook', placement: 'feed', deleted_at: null, ...post }],
    content_variants: [],
    publish_jobs: [],
    accounts: [{ id: 'acc-1', timezone: 'Europe/London' }],
    ...extra,
  });
  state.context = { supabase: db.client, accountId: 'acc-1', features: {} };
}

beforeEach(() => {
  seed();
});

describe('planner refusals', () => {
  it.each([
    ['approving', () => actions.approveDraftContent({ contentId: MISSING })],
    ['deleting', () => actions.deletePlannerContent({ contentId: MISSING })],
    ['archiving', () => actions.archivePlannerFailure({ contentId: MISSING })],
    ['changing the pictures of', () => actions.updatePlannerContentMedia({ contentId: MISSING, media: [{ assetId: ASSET }] })],
    ['restoring', () => actions.restorePlannerContent({ contentId: MISSING })],
    ['deleting for good', () => actions.permanentlyDeletePlannerContent({ contentId: MISSING })],
    ['saving the copy of', () => actions.updatePlannerContentBody({ contentId: MISSING, body: 'Words' })],
    ['moving', () => actions.updatePlannerContentSchedule({ contentId: MISSING, date: '2027-02-06', time: '12:00' })],
    ['publishing', () => actions.publishPlannerContentNow({ contentId: MISSING })],
  ])('says the post is gone when %s a post that is not there', async (_label, call) => {
    await expect(call()).resolves.toEqual({ error: 'That post could not be found. Refresh the planner and try again.' });
  });

  it('says why a published post cannot be moved', async () => {
    seed({ status: 'posted' });
    await expect(actions.updatePlannerContentSchedule({ contentId: ID, date: '2027-02-06', time: '12:00' })).resolves.toEqual({
      error: 'This post has already been processed and can no longer be rescheduled.',
    });
  });

  it('says when the day has no free slot left', async () => {
    const taken = Array.from({ length: 48 }, (_, slot) => ({
      id: `other-${slot}`,
      account_id: 'acc-1',
      platform: 'facebook',
      placement: 'feed',
      deleted_at: null,
      scheduled_for: new Date(Date.UTC(2027, 1, 6, 0, slot * 30)).toISOString(),
    }));
    seed();
    const supabase = (state.context as { supabase: { from: (table: string) => { insert: (rows: Row[]) => PromiseLike<unknown> } } }).supabase;
    await supabase.from('content_items').insert(taken);
    await expect(actions.updatePlannerContentSchedule({ contentId: ID, date: '2027-02-06', time: '12:00' })).resolves.toEqual({
      error: 'No open 30-minute slots remain on that day for this channel.',
    });
  });

  it('says only failed posts can be archived', async () => {
    await expect(actions.archivePlannerFailure({ contentId: ID })).resolves.toEqual({
      error: 'Only failed posts can be archived from this action.',
    });
  });

  it('says only posts in Trash can be deleted for good', async () => {
    await expect(actions.permanentlyDeletePlannerContent({ contentId: ID })).resolves.toEqual({
      error: 'Only items in trash can be deleted permanently.',
    });
  });

  it('asks for copy before saving a feed post', async () => {
    await expect(actions.updatePlannerContentBody({ contentId: ID, body: '   ' })).resolves.toEqual({
      error: 'Write something before saving.',
    });
  });

  it('refuses one that is not this brand\'s', async () => {
    await expect(actions.updatePlannerContentMedia({ contentId: ID, media: [{ assetId: ASSET }] })).resolves.toEqual({
      error: 'Some media assets do not belong to this account.',
    });
  });
});
