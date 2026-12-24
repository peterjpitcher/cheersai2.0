import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** A change that stops part way says which posts had already gone. */

const context = vi.hoisted(() => ({ value: undefined as unknown, client: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: async () => context.value }));
vi.mock('@/lib/billing/entitlement-server', () => ({ assertEntitled: vi.fn(), requireEntitledContext: async () => context.value }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => context.client }));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: vi.fn(async () => []) }));
vi.mock('@/lib/tournament/overlay', () => ({ compositeOverlay: vi.fn(async () => Buffer.from('picture')) }));

import { compositeOverlay } from '@/lib/tournament/overlay';
import { importFixtures, saveAndGenerateFixture, updateFixture, updateTournamentStatus } from '@/app/actions/tournament';

const post = (id: string, status = 'scheduled'): Row => ({
  id, account_id: 'acc-1', status, platform: 'facebook', placement: 'feed', scheduled_for: '2027-06-16T19:00:00Z', deleted_at: null,
  prompt_context: { source: 'tournament', tournament_id: 't-1', tournament_fixture_id: 'f-1' },
});

const game = (): Row => ({
  id: 'f-1', tournament_id: 't-1', match_number: 1, round: 'group_stage', group_name: 'Group A',
  team_a: 'England', team_b: 'Croatia', teams_confirmed: true, showing: true, booking_url: null,
  kick_off_at: '2027-06-17T19:00:00Z', content_generated: true, generation_claimed_at: null,
});

function seed() {
  const db = filteringDb({
    content_items: [post('waiting')],
    publish_jobs: [{ id: 'job-1', content_item_id: 'waiting', account_id: 'acc-1', status: 'queued', error_code: null }],
    platform_send_jobs: [], gbp_posts: [], content_variants: [],
    social_connections: [{ account_id: 'acc-1', provider: 'facebook', status: 'active' }],
    tournament_fixtures: [game()],
    tournaments: [{ id: 't-1', account_id: 'acc-1', sport: 'football', name: 'Cup', status: 'active', platforms: ['facebook'], base_image_square_id: 'square', base_image_story_id: 'square', post_template: '{team_a} vs {team_b}', post_lead_hours: 24 }],
    link_in_bio_profiles: [{ account_id: 'acc-1', display_name: 'The Red Lion', booking_url: 'https://venue.example/book', theme: {} }],
    accounts: [{ id: 'acc-1', display_name: 'Red Lion' }],
    media_assets: [{ id: 'square', account_id: 'acc-1', storage_path: 'base.jpg' }],
  });
  const storage = { from: () => ({
    download: async () => ({ data: new Blob(['base']), error: null }),
    upload: async () => ({ error: null }),
    remove: async () => ({ error: null }),
  }) };
  context.client = { ...db.client, storage };
  context.value = { supabase: context.client, accountId: 'acc-1', features: {} };
  return db;
}

/** Run something just before the first matching call on a table. */
function before(db: ReturnType<typeof seed>, table: string, method: 'update' | 'delete', run: () => void) {
  const client = context.client as { from: (name: string) => Record<string, (...args: unknown[]) => unknown> };
  let done = false;
  context.client = { ...client, from: (name: string) => {
    const query = client.from(name);
    if (name !== table) return query;
    const call = query[method]!.bind(query);
    query[method] = (...args: unknown[]) => {
      if (!done) { done = true; run(); }
      return call(...args);
    };
    return query;
  } };
  context.value = { supabase: context.client, accountId: 'acc-1', features: {} };
}

vi.spyOn(console, 'log').mockImplementation(() => undefined);
vi.spyOn(console, 'error').mockImplementation(() => undefined);

let db: ReturnType<typeof seed>;
beforeEach(() => {
  db = seed();
});

const edit = (change: Record<string, unknown> = {}) => ({
  teamA: 'England', teamB: 'Panama', teamsConfirmed: true, showing: true, bookingUrl: '',
  kickOffAt: '2027-06-17T19:00:00Z', ...change,
});
const agreed = { confirmed: true, postIds: ['waiting'] };
const incoming = { matchNumber: 1, round: 'group_stage', teamA: 'England', teamB: 'Croatia', kickOffAt: '2027-06-18T19:00:00Z' };
/** The check made after a delete, to see whether a game still has posts. */
const failRecheck = () => before(db, 'content_items', 'delete', () => db.fail({ table: 'content_items', operation: 'select', times: 20 }));

describe('after posts have gone', () => {
  it('says so when saving then generating fails', async () => {
    vi.mocked(compositeOverlay).mockRejectedValueOnce(new Error('render failed'));
    const result = await saveAndGenerateFixture('t-1', 'f-1', edit());

    expect(result).toMatchObject({ success: false, saved: true, error: expect.any(String) });
    expect(result.error).toContain('1 unsent post removed');
  });

  it.each([
    ['saving a game', () => updateFixture('t-1', 'f-1', edit(), agreed)],
    ['changing the status', () => updateTournamentStatus('t-1', 'draft', agreed)],
    ['importing', async () => {
      const result = await importFixtures('t-1', [incoming], agreed);
      return { error: result.errors[0]?.error };
    }],
  ])('says so when %s fails part way through the removal', async (_name, change) => {
    failRecheck();

    const result = await change();

    expect(db.tables.content_items).toHaveLength(0);
    expect(result.error).toContain('1 unsent post removed');
  });

  it('says when a post started sending before it could be removed', async () => {
    before(db, 'publish_jobs', 'delete', () => Object.assign(db.tables.publish_jobs![0]!, { status: 'in_progress' }));

    const result = await updateFixture('t-1', 'f-1', edit(), agreed);

    expect(result).toEqual({ success: true, notice: '1 post had already started sending and may show the old details.' });
  });

  it('still says it when the new posts are then made', async () => {
    before(db, 'publish_jobs', 'delete', () => Object.assign(db.tables.publish_jobs![0]!, { status: 'in_progress' }));

    const result = await saveAndGenerateFixture('t-1', 'f-1', edit());

    expect(result).toEqual({ success: true, notice: '1 post had already started sending and may show the old details.' });
  });
});

describe('importing a football file', () => {
  const written = () => db.tables.tournament_fixtures!.at(-1)!;
  const unchanged = { matchNumber: 1, round: 'group_stage', teamA: 'England', teamB: 'Croatia', kickOffAt: '2027-06-17T19:00:00Z' };

  it.each([
    ['the file says no', { teamsConfirmed: false }, true, false],
    ['the file is blank and the teams are the same', {}, false, false],
    ['the file is blank and a team has changed', { teamB: 'Panama' }, false, true],
    ['the file says yes to a placeholder', { teamB: 'TBC', teamsConfirmed: true }, true, false],
  ])('keeps the confirmation right when %s', async (_name, row, savedValue, expected) => {
    db.tables.content_items!.length = 0;
    db.tables.tournament_fixtures![0]!.teams_confirmed = savedValue;

    await importFixtures('t-1', [{ ...unchanged, ...row }]);

    expect(written().teams_confirmed).toBe(expected);
  });

  it('decides what changed from the game as it is once claimed', async () => {
    // Someone moves the kick-off just as the import starts.
    before(db, 'tournament_fixtures', 'update', () => Object.assign(db.tables.tournament_fixtures![0]!, { kick_off_at: '2027-06-20T15:00:00Z' }));

    const result = await importFixtures('t-1', [unchanged]);

    expect(result.needsConfirm?.title).toBe('Remove 1 unsent post?');
    expect(db.tables.content_items).toHaveLength(1);
  });

  it('holds a game while it imports, even one the file does not change', async () => {
    db.tables.tournament_fixtures![0]!.generation_claimed_at = new Date().toISOString();

    const result = await importFixtures('t-1', [unchanged]);

    expect(result).toMatchObject({ success: false });
    expect(result.errors[0]?.error).toContain('nothing was changed');
  });
});
