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

describe('pictures when unsent tournament posts are deleted', () => {
  const own = 'tournaments/t-1/f-1/facebook-feed-1.jpg';
  const asset = (id: string, path: string): Row => ({ id, account_id: 'acc-1', storage_path: path });
  const draft = (id: string): Row => ({
    ...post(id, 'draft'),
    prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1', tournament_id: 't-1' },
  });

  function pictures(assets: Row[], mediaIds: string[], extra: Row[] = []) {
    const removed: string[] = [];
    const items = [draft('draft'), ...extra];
    const db = filteringDb({
      content_items: items,
      content_variants: [
        { content_item_id: 'draft', media_ids: mediaIds, content_items: { account_id: 'acc-1', status: 'draft' } },
      ],
      media_assets: assets,
      publish_jobs: [],
      platform_send_jobs: [],
      gbp_posts: [],
      tournament_fixtures: [{ id: 'f-1', tournament_id: 't-1', content_generated: true }],
      tournaments: [{ id: 't-1', account_id: 'acc-1' }],
    });
    // The database drops a post's variants with it.
    const from = (table: string) => {
      if (table === 'content_variants') {
        const live = new Set(db.tables.content_items!.map((row) => row.id));
        db.tables.content_variants = db.tables.content_variants!.filter((row) => live.has(row.content_item_id));
      }
      return db.client.from(table);
    };
    const storage = { from: () => ({ remove: async (paths: string[]) => (removed.push(...paths), { error: null }) }) };
    context.value = { supabase: { from, storage }, accountId: 'acc-1' };
    return { db, removed };
  }

  const assetIds = (db: ReturnType<typeof filteringDb>) => db.tables.media_assets!.map((row) => row.id);

  it('removes the generated picture and never one from the library', async () => {
    const { db, removed } = pictures([asset('made', own), asset('mine', 'acc-1/mine/roast.jpg')], ['made', 'mine']);

    expect(await deleteFixture('t-1', 'f-1')).toEqual({ success: true });

    expect(assetIds(db)).toEqual(['mine']);
    expect(removed).toEqual([own]);
  });

  it('keeps a base picture the owner uploaded, even when no longer the base', async () => {
    const base = 'tournaments/t-1/base/acc-1/old.webp';
    const { db, removed } = pictures([asset('base', base)], ['base']);

    await deleteFixture('t-1', 'f-1');

    expect(assetIds(db)).toEqual(['base']);
    expect(removed).toEqual([]);
  });

  it('keeps a file another picture shares', async () => {
    const { db, removed } = pictures([asset('made', own), asset('older', own)], ['made']);

    await deleteFixture('t-1', 'f-1');

    expect(assetIds(db)).toEqual(['older']);
    expect(removed).toEqual([]);
  });

  it('keeps every picture and says it failed when the posts cannot be deleted', async () => {
    const { db, removed } = pictures([asset('made', own)], ['made']);
    db.fail({ table: 'content_items', operation: 'delete' });

    expect((await deleteFixture('t-1', 'f-1')).success).toBe(false);
    expect(assetIds(db)).toEqual(['made']);
    expect(removed).toEqual([]);
  });

  it('clears the posts of a game no longer marked as generated', async () => {
    const { db } = pictures([], []);
    fixture.contentGenerated = false;
    try {
      expect(await deleteTournament('t-1')).toEqual({ success: true });
    } finally {
      fixture.contentGenerated = true;
    }

    expect(db.tables.content_items).toEqual([]);
  });
});
