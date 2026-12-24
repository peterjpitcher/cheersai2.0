import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** Deleting a game or a tournament removes unsent posts only. */

const context = vi.hoisted(() => ({ value: undefined as unknown }));
const fixture = { id: 'f-1', contentGenerated: true, kickOffAt: new Date('2027-01-09T15:00:00Z') };

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: async () => context.value }));
vi.mock('@/lib/tournament/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tournament/queries')>()),
  getTournamentById: async () => ({ id: 't-1', sport: 'football' }),
  getFixtureById: async () => fixture,
  getFixturesByTournament: async () => [fixture],
}));

import { deleteFixture, deleteTournament } from '@/app/actions/tournament';

const post = (id: string, status: string): Row => ({
  id,
  account_id: 'acc-1',
  status,
  platform: 'facebook',
  deleted_at: null,
  prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' },
});

function seed() {
  const db = filteringDb({
    content_items: [
      post('posted', 'posted'),
      // The sender's own job carries no account id.
      post('sent-job', 'scheduled'),
      post('unconfirmed', 'failed'),
      post('draft', 'draft'),
    ],
    publish_jobs: [
      { id: 'job-1', content_item_id: 'sent-job', status: 'succeeded', error_code: null },
      { id: 'job-2', content_item_id: 'unconfirmed', status: 'failed', error_code: 'SEND_UNCONFIRMED' },
    ],
    platform_send_jobs: [],
    gbp_posts: [],
    content_variants: [],
    media_assets: [],
    tournament_fixtures: [{ id: 'f-1', tournament_id: 't-1', content_generated: true }],
    tournaments: [{ id: 't-1', account_id: 'acc-1' }],
  });
  const storage = { from: () => ({ remove: async () => ({ error: null }) }) };
  context.value = { supabase: { ...db.client, storage }, accountId: 'acc-1' };
  return db;
}

const ids = (db: ReturnType<typeof seed>) => db.tables.content_items!.map((row) => row.id);

describe.each([
  ['deleting a game', () => deleteFixture('t-1', 'f-1')],
  ['deleting a tournament', () => deleteTournament('t-1')],
])('%s', (_name, remove) => {
  let db: ReturnType<typeof seed>;
  beforeEach(() => {
    db = seed();
  });

  it('keeps every post that went out, or may have', async () => {
    expect(await remove()).toEqual({ success: true });
    expect(ids(db)).toEqual(['posted', 'sent-job', 'unconfirmed']);
  });

  it('deletes nothing when the send records cannot be read', async () => {
    db.fail({ table: 'publish_jobs', operation: 'select', times: 10 });

    expect((await remove()).success).toBe(false);
    expect(ids(db)).toHaveLength(4);
  });
});
