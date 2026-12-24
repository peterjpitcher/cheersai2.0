import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** Changing a game, a tournament or an import deals with the posts not yet sent. */

const context = vi.hoisted(() => ({ value: undefined as unknown, client: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: async () => context.value }));
vi.mock('@/lib/billing/entitlement-server', () => ({ assertEntitled: vi.fn(), requireEntitledContext: async () => context.value }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => context.client }));

import { deleteFixture, deleteTournament, importFixtures, toggleFixtureShowing, updateFixture, updateTournamentStatus } from '@/app/actions/tournament';

const post = (id: string, status: string): Row => ({
  id,
  account_id: 'acc-1',
  status,
  platform: 'facebook',
  placement: 'feed',
  scheduled_for: '2027-06-16T19:00:00Z',
  deleted_at: null,
  prompt_context: { source: 'tournament', tournament_id: 't-1', tournament_fixture_id: 'f-1' },
});

const game = (): Row => ({
  id: 'f-1', tournament_id: 't-1', match_number: 1, round: 'group_stage', group_name: 'Group A',
  team_a: 'England', team_b: 'Croatia', teams_confirmed: true, showing: true, booking_url: null,
  kick_off_at: '2027-06-17T19:00:00Z', content_generated: true,
});

function seed() {
  const db = filteringDb({
    content_items: [post('posted', 'posted'), post('waiting', 'scheduled'), post('sending', 'scheduled')],
    publish_jobs: [
      { id: 'job-1', content_item_id: 'waiting', account_id: 'acc-1', status: 'queued', error_code: null },
      { id: 'job-2', content_item_id: 'sending', account_id: 'acc-1', status: 'in_progress', error_code: null },
    ],
    platform_send_jobs: [], gbp_posts: [], content_variants: [], media_assets: [],
    tournament_fixtures: [game()],
    tournaments: [{ id: 't-1', account_id: 'acc-1', sport: 'football', status: 'active', platforms: ['facebook'], post_template: 'x' }],
  });
  const storage = { from: () => ({ remove: async () => ({ error: null }) }) };
  context.client = { ...db.client, storage };
  context.value = { supabase: context.client, accountId: 'acc-1', features: {} };
  return db;
}

let db: ReturnType<typeof seed>;
beforeEach(() => {
  db = seed();
});

/** Say yes to the question a change asks. */
async function yes<T extends { needsConfirm?: { postIds: string[] } }>(change: (answer: { confirmed?: boolean; postIds?: string[] }) => Promise<T>): Promise<T> {
  const asked = await change({});
  return change({ confirmed: true, postIds: asked.needsConfirm!.postIds });
}
const posts = () => db.tables.content_items!.map((row) => row.id);
const row = () => db.tables.tournament_fixtures![0]!;
const edit = (change: Record<string, unknown> = {}) => ({
  teamA: 'England', teamB: 'Croatia', teamsConfirmed: true, showing: true, bookingUrl: '',
  kickOffAt: '2027-06-17T19:00:00Z', ...change,
});

describe('a football game that changes', () => {
  it('asks first, naming the posts, and changes nothing', async () => {
    const result = await updateFixture('t-1', 'f-1', edit({ kickOffAt: '2027-06-18T19:00:00Z' }));

    expect(result.success).toBe(false);
    expect(result.needsConfirm?.title).toBe('Remove 1 unsent post?');
    expect(result.needsConfirm?.description).toContain('Facebook post (Wed 16 Jun, 20:00)');
    expect(posts()).toEqual(['posted', 'waiting', 'sending']);
    expect(row().kick_off_at).toBe('2027-06-17T19:00:00Z');
  });

  it.each([
    ['kick-off', { kickOffAt: '2027-06-18T19:00:00Z' }],
    ['team', { teamB: 'Panama' }],
  ])('removes the unsent posts after a yes when the %s changes, and keeps sent ones', async (_name, change) => {
    const result = await yes((answer) => updateFixture('t-1', 'f-1', edit(change), answer));

    expect(result).toEqual({ success: true, notice: '1 unsent post removed. Generate new ones when you are ready.' });
    expect(posts()).toEqual(['posted', 'sending']);
    expect(row().content_generated).toBe(false);
  });

  it('keeps every post when nothing they say changes', async () => {
    expect(await updateFixture('t-1', 'f-1', edit({ showingNote: 'Garden screen' }))).toEqual({ success: true });
    expect(posts()).toHaveLength(3);
    expect(row().content_generated).toBe(true);
  });

  it('asks before turning showing off removes a post', async () => {
    const result = await toggleFixtureShowing('t-1', 'f-1', false);

    expect(result.needsConfirm).toBeDefined();
    expect(row().showing).toBe(true);
    expect(posts()).toHaveLength(3);
  });

  it('saves nothing when the send records cannot be read', async () => {
    db.fail({ table: 'publish_jobs', operation: 'select', times: 10 });

    const result = await updateFixture('t-1', 'f-1', edit({ teamB: 'Panama' }), { confirmed: true, postIds: ['waiting'] });

    expect(result.success).toBe(false);
    expect(row().team_b).toBe('Croatia');
    expect(posts()).toHaveLength(3);
  });
});

describe.each(['draft', 'archived'] as const)('setting a tournament to %s', (status) => {
  it('asks first', async () => {
    const result = await updateTournamentStatus('t-1', status);

    expect(result.needsConfirm).toBeDefined();
    expect(db.tables.tournaments![0]!.status).toBe('active');
    expect(posts()).toHaveLength(3);
  });

  it('removes the unsent posts after a yes and says so', async () => {
    const result = await yes((answer) => updateTournamentStatus('t-1', status, answer));

    expect(result.notice).toContain('1 unsent post removed');
    expect(posts()).toEqual(['posted', 'sending']);
    expect(db.tables.tournaments![0]!.status).toBe(status);
  });
});

describe('importing a file again', () => {
  const incoming = { matchNumber: 1, round: 'group_stage', teamA: 'England', teamB: 'Croatia', kickOffAt: '2027-06-18T19:00:00Z' };

  it('asks before replacing posts that would carry the old time', async () => {
    const result = await importFixtures('t-1', [incoming]);

    expect(result.needsConfirm).toBeDefined();
    expect(row().kick_off_at).toBe('2027-06-17T19:00:00Z');
    expect(posts()).toHaveLength(3);
  });

  it('removes them after a yes, and keeps the columns the file does not have', async () => {
    const result = await yes((answer) => importFixtures('t-1', [incoming], answer));

    expect(result).toMatchObject({ success: true, imported: 1, errors: [] });
    expect(result.notice).toContain('1 unsent post removed');
    expect(posts()).toEqual(['posted', 'sending']);
    // The stand-in appends an upsert, so this is what was written.
    const written = db.tables.tournament_fixtures!.at(-1)!;
    expect(written).not.toHaveProperty('showing');
    expect(written).not.toHaveProperty('group_name');
    expect(written).not.toHaveProperty('venue_city');
  });

  it('names the line of the file that could not be imported', async () => {
    const result = await importFixtures('t-1', [{ ...incoming, rowNumber: 7, kickOffAt: 'next Tuesday' }]);

    expect(result.errors).toEqual([{ row: 7, error: expect.any(String) }]);
  });
});

describe('the list that was agreed to', () => {
  const later = () => edit({ teamB: 'Panama' });

  it('asks again when the posts have changed since the question', async () => {
    const asked = await updateFixture('t-1', 'f-1', later());
    db.tables.content_items!.push(post('new', 'scheduled'));

    const result = await updateFixture('t-1', 'f-1', later(), { confirmed: true, postIds: asked.needsConfirm!.postIds });

    expect(result.needsConfirm?.postIds.sort()).toEqual(['new', 'waiting']);
    expect(posts()).toEqual(['posted', 'waiting', 'sending', 'new']);
    expect(row().team_b).toBe('Croatia');
  });

  it('names posts in the Trash, deletes them and counts them apart', async () => {
    db.tables.content_items!.push({ ...post('binned', 'scheduled'), deleted_at: '2027-06-01T00:00:00Z' });

    const asked = await updateFixture('t-1', 'f-1', later());
    expect(asked.needsConfirm?.title).toBe('Remove 1 unsent post?');
    expect(asked.needsConfirm?.description).toContain('1 post in the Trash will be deleted for good');

    const result = await updateFixture('t-1', 'f-1', later(), { confirmed: true, postIds: asked.needsConfirm!.postIds });

    expect(result.notice).toBe('1 unsent post removed. 1 post in the Trash deleted for good. Generate new ones when you are ready.');
    expect(posts()).toEqual(['posted', 'sending']);
  });
});

describe('a save that cannot finish', () => {
  it('refuses a match number already taken before any post goes', async () => {
    db.tables.tournament_fixtures!.push({ ...game(), id: 'f-2', match_number: 2 });

    const result = await updateFixture('t-1', 'f-1', edit({ teamB: 'Panama', matchNumber: 2 }));

    expect(result).toEqual({ success: false, error: 'A fixture with this match number already exists in this tournament.' });
    expect(posts()).toHaveLength(3);
  });

  it('says how many posts had already gone', async () => {
    db.fail({ table: 'tournament_fixtures', operation: 'update', when: (changes) => 'team_b' in changes });

    const result = await yes((answer) => updateFixture('t-1', 'f-1', edit({ teamB: 'Panama' }), answer));

    expect(result.success).toBe(false);
    expect(result.error).toContain('1 unsent post removed.');
  });
});

describe('while posts are being created', () => {
  const claimed = () => Object.assign(row(), { generation_claimed_at: new Date().toISOString() });

  it.each([
    ['saving the game', () => updateFixture('t-1', 'f-1', edit({ teamB: 'Panama' }))],
    ['turning showing off', () => toggleFixtureShowing('t-1', 'f-1', false)],
    ['setting draft', () => updateTournamentStatus('t-1', 'draft')],
    ['archiving', () => updateTournamentStatus('t-1', 'archived')],
    ['deleting the game', () => deleteFixture('t-1', 'f-1')],
    ['deleting the tournament', () => deleteTournament('t-1')],
    ['importing', async () => {
      const result = await importFixtures('t-1', [{ matchNumber: 1, round: 'group_stage', teamA: 'England', teamB: 'Panama', kickOffAt: '2027-06-17T19:00:00Z' }]);
      return { success: result.success, error: result.errors[0]?.error };
    }],
  ])('refuses %s and changes nothing', async (_name, change) => {
    claimed();

    const result = await change();

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('nothing was changed') });
    expect(posts()).toHaveLength(3);
    expect(row()).toMatchObject({ team_b: 'Croatia', showing: true });
    expect(db.tables.tournaments![0]!.status).toBe('active');
  });
});
