import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** Deleting a game or a tournament removes unsent posts only. */

const context = vi.hoisted(() => ({ value: undefined as unknown }));
const fixture = { id: 'f-1', contentGenerated: true, kickOffAt: new Date('2027-01-09T15:00:00Z') };

let allGames: Array<typeof fixture> = [fixture];

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: async () => context.value }));
vi.mock('@/lib/tournament/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tournament/queries')>()),
  getTournamentById: async () => ({ id: 't-1', sport: 'football' }),
  getFixtureById: async () => fixture,
  getFixturesByTournament: async () => allGames,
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
    const sent = { ...draft('sent'), status: 'posted' };
    const { db, removed } = pictures([asset('made', own), asset('older', own)], ['made'], [sent]);
    db.tables.content_variants!.push({ content_item_id: 'sent', media_ids: ['older'], content_items: { account_id: 'acc-1', status: 'posted' } });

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

describe('deleting a large tournament', () => {
  const games = Array.from({ length: 100 }, (_, at) => `f-${at}`);
  const slots = ['a', 'b', 'c', 'd'];
  const path = (game: string, slot: string) => `tournaments/t-1/${game}/${slot}.jpg`;

  function large({ posts = true } = {}) {
    const made = games.flatMap((game) => slots.map((slot) => ({ game, slot, id: `${game}-${slot}` })));
    const db = filteringDb({
      content_items: posts
        ? made.map((one) => ({
            ...post(`post-${one.id}`, 'draft'),
            prompt_context: { source: 'tournament', tournament_fixture_id: one.game, tournament_id: 't-1' },
          }))
        : [],
      content_variants: [],
      media_assets: made.map((one) => ({ id: `pic-${one.id}`, account_id: 'acc-1', storage_path: path(one.game, one.slot) })),
      publish_jobs: [],
      platform_send_jobs: [],
      gbp_posts: [],
      tournament_fixtures: games.map((id) => ({ id, tournament_id: 't-1' })),
      tournaments: [{ id: 't-1', account_id: 'acc-1' }],
    });
    db.tables.content_variants = posts
      ? made.map((one) => ({
          content_item_id: `post-${one.id}`,
          media_ids: [`pic-${one.id}`],
          content_items: { account_id: 'acc-1', status: 'draft' },
        }))
      : [];
    let queries = 0;
    const removed: string[] = [];
    const from = (table: string) => {
      queries += 1;
      // The database drops a post's variants with it.
      if (table === 'content_variants') {
        const live = new Set(db.tables.content_items!.map((row) => row.id));
        db.tables.content_variants = db.tables.content_variants!.filter((row) => live.has(row.content_item_id));
      }
      return db.client.from(table);
    };
    const storage = { from: () => ({ remove: async (paths: string[]) => (removed.push(...paths), { error: null }) }) };
    context.value = { supabase: { from, storage }, accountId: 'acc-1' };
    allGames = games.map((id) => ({ ...fixture, id }));
    return { db, removed, count: () => queries };
  }

  afterEach(() => {
    allGames = [fixture];
  });

  it('asks a bounded number of questions for 400 pictures', async () => {
    const { db, removed, count } = large();

    expect(await deleteTournament('t-1')).toEqual({ success: true });

    expect(db.tables.content_items).toEqual([]);
    expect(db.tables.media_assets).toEqual([]);
    expect(removed).toHaveLength(400);
    // Two lookups and a flag check per game, and a few chunked queries for the rest.
    expect(count()).toBeLessThan(800);
  }, 30_000);

  it('picks up pictures an earlier run left after their posts had gone', { timeout: 30_000 }, async () => {
    const { db, removed } = large({ posts: false });

    expect(await deleteTournament('t-1')).toEqual({ success: true });

    expect(db.tables.media_assets).toEqual([]);
    expect(removed).toHaveLength(400);
  });

  it('keeps the tournament and every picture when use cannot be checked, then finishes', { timeout: 30_000 }, async () => {
    const { db, removed } = large({ posts: false });
    db.fail({ table: 'link_in_bio_tiles', operation: 'select' });

    expect(await deleteTournament('t-1')).toEqual({ success: false, error: expect.stringContaining('try again') });
    expect(db.tables.tournaments).toHaveLength(1);
    expect(db.tables.media_assets).toHaveLength(400);
    expect(removed).toEqual([]);

    expect(await deleteTournament('t-1')).toEqual({ success: true });
    expect(db.tables.media_assets).toEqual([]);
  });
});
