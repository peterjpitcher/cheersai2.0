import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

/** Pressing Generate twice at once makes one set of posts, under the brand's own name. */

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: vi.fn(async () => []) }));
vi.mock('@/lib/tournament/overlay', () => ({ compositeOverlay: vi.fn(async () => Buffer.from('picture')) }));

import { generateFixtureContent } from '@/lib/tournament/generate';
import { compositeOverlay } from '@/lib/tournament/overlay';

vi.spyOn(console, 'log').mockImplementation(() => undefined);
vi.spyOn(console, 'error').mockImplementation(() => undefined);

const tournament = {
  id: 't-1', accountId: 'acc-1', sport: 'football' as const, name: 'Cup', status: 'active' as const,
  platforms: ['facebook' as const], baseImageSquareId: 'square', baseImageStoryId: null,
  postTemplate: '{team_a} vs {team_b}', houseRulesText: null, postLeadHours: 24,
};
const fixture = {
  id: 'f-1', tournamentId: 't-1', matchNumber: 1, round: 'group_stage' as const, groupName: null,
  teamA: 'England', teamB: 'Croatia', teamsConfirmed: true, showing: true, contentGenerated: false,
  kickOffAt: '2027-06-17T19:00:00Z', bookingUrl: null,
};

function seed(bookingUrl: string | null = 'https://venue.example/book') {
  const db = filteringDb({
    tournaments: [{ id: 't-1', account_id: 'acc-1', sport: 'football', name: 'Cup', status: 'active', platforms: ['facebook'], base_image_square_id: 'square', base_image_story_id: null, post_template: '{team_a} vs {team_b}', house_rules_text: null, post_lead_hours: 24 }],
    tournament_fixtures: [{ id: 'f-1', tournament_id: 't-1', match_number: 1, round: 'group_stage', group_name: null, team_a: 'England', team_b: 'Croatia', teams_confirmed: true, showing: true, kick_off_at: '2027-06-17T19:00:00Z', booking_url: null, content_generated: false, generation_claimed_at: null }],
    link_in_bio_profiles: [{ account_id: 'acc-1', display_name: 'The Red Lion', booking_url: bookingUrl, theme: {} }],
    accounts: [{ id: 'acc-1', display_name: 'Red Lion account' }],
    media_assets: [{ id: 'square', account_id: 'acc-1', storage_path: 'tournaments/t-1/base/square.jpg' }],
    content_items: [], content_variants: [], publish_jobs: [], platform_send_jobs: [], gbp_posts: [],
  });
  const storage = { from: () => ({
    download: async () => ({ data: new Blob(['base']), error: null }),
    upload: async () => ({ error: null }),
    remove: async () => ({ error: null }),
  }) };
  // The database gives a new post and picture an id; the stand-in does not.
  let nextId = 0;
  const from = (table: string) => {
    const query = db.client.from(table);
    if (table !== 'content_items' && table !== 'media_assets') return query;
    const insert = (query.insert as (row: Record<string, unknown>) => unknown).bind(query);
    query.insert = ((row: Record<string, unknown>) => insert({ id: `${table}-${++nextId}`, ...row })) as unknown as typeof query.insert;
    return query;
  };
  state.client = { ...db.client, from, storage };
  return db;
}

describe('generating a game', () => {
  it('creates one set of posts for two simultaneous requests', async () => {
    const db = seed();

    await Promise.allSettled([
      generateFixtureContent(tournament as never, fixture as never),
      generateFixtureContent(tournament as never, fixture as never),
    ]);

    expect(db.tables.content_items).toHaveLength(1);
    expect(db.tables.tournament_fixtures![0]).toMatchObject({ content_generated: true, generation_claimed_at: null });
  });

  it("uses the brand's own name and booking link", async () => {
    const db = seed();

    await generateFixtureContent(tournament as never, fixture as never);

    const body = String(db.tables.content_variants![0]!.body);
    expect(body).toContain('Settle in at The Red Lion');
    expect(body).toContain('Book a table: https://venue.example/book');
    expect(body).not.toContain('anchor');
  });

  it("uses the game's own booking link when it has one", async () => {
    const db = seed();

    db.tables.tournament_fixtures![0]!.booking_url = 'https://venue.example/final';

    await generateFixtureContent(tournament as never, fixture as never);

    expect(db.tables.content_variants![0]!.body).toContain('Book a table: https://venue.example/final');
  });

  it('refuses without a booking link and says where to add one', async () => {
    const db = seed(null);

    await expect(generateFixtureContent(tournament as never, fixture as never)).rejects.toThrow('Settings, under Link in bio');
    expect(db.tables.content_items).toHaveLength(0);
  });

  it('writes from the game as saved, not from the copy it was handed', async () => {
    const db = seed();
    db.tables.tournament_fixtures![0]!.kick_off_at = '2027-06-20T15:00:00Z';

    await generateFixtureContent(tournament as never, fixture as never);

    expect((db.tables.content_items![0]!.prompt_context as { eventStart: string }).eventStart).toBe('2027-06-20T15:00:00.000Z');
  });

  it.each([
    ['is no longer showing', 'tournament_fixtures', { showing: false }],
    ['has unconfirmed teams', 'tournament_fixtures', { teams_confirmed: false }],
    ['belongs to a tournament set to draft', 'tournaments', { status: 'draft' }],
  ])('makes nothing for a game that %s', async (_name, table, change) => {
    const db = seed();
    Object.assign(db.tables[table]![0]!, change);

    await expect(generateFixtureContent(tournament as never, fixture as never)).rejects.toThrow('can no longer be posted about');
    expect(db.tables.content_items).toHaveLength(0);
  });

  it.each([
    ['the kick-off moves', 'tournament_fixtures', { kick_off_at: '2027-06-20T15:00:00Z' }],
    ['the tournament is archived', 'tournaments', { status: 'archived' }],
  ])('keeps nothing when %s while the pictures are made', async (_name, table, change) => {
    const db = seed();
    vi.mocked(compositeOverlay).mockImplementationOnce(async () => {
      Object.assign(db.tables[table]![0]!, change);
      return Buffer.from('picture');
    });

    await expect(generateFixtureContent(tournament as never, fixture as never)).rejects.toThrow();

    expect(db.tables.content_items).toHaveLength(0);
    expect(db.tables.tournament_fixtures![0]!.content_generated).toBe(false);
  });

  it('says a post is kept as a draft when it cannot be taken back', async () => {
    const db = seed();
    db.fail({ table: 'content_items', operation: 'delete' });
    vi.mocked(compositeOverlay).mockImplementationOnce(async () => {
      Object.assign(db.tables.tournament_fixtures![0]!, { kick_off_at: '2027-06-20T15:00:00Z' });
      return Buffer.from('picture');
    });

    const failed = generateFixtureContent(tournament as never, fixture as never);

    await expect(failed).rejects.toThrow('1 post could not be removed and is kept as a draft');
    await expect(failed).rejects.not.toThrow('nothing was kept');
    expect(db.tables.content_items![0]!.status).toBe('draft');
  });

  it('says what it had already removed when a new set then fails', async () => {
    const db = seed();
    db.tables.content_items!.push({ id: 'old', account_id: 'acc-1', platform: 'facebook', placement: 'feed', status: 'scheduled', deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' } });
    vi.mocked(compositeOverlay).mockRejectedValueOnce(new Error('render failed'));

    await expect(generateFixtureContent(tournament as never, fixture as never, 0, { replace: true }))
      .rejects.toThrow('1 unsent post removed');
  });

  it.each(['publishing', 'uncertain'])('does not make a second post for one that is %s', async (status) => {
    const db = seed();
    db.tables.content_items!.push({ id: 'out', account_id: 'acc-1', platform: 'facebook', placement: 'feed', status, deleted_at: null, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' } });

    await generateFixtureContent(tournament as never, fixture as never);

    expect(db.tables.content_items!.map((row) => row.id)).toEqual(['out']);
  });

  it.each([
    ['its send was never confirmed', null, { status: 'failed', error_code: 'SEND_UNCONFIRMED' }],
    ['it went out and was then binned', '2027-01-01T00:00:00Z', { status: 'succeeded', error_code: null }],
  ])('does not make a second post when %s', async (_name, deletedAt, job) => {
    const db = seed();
    db.tables.content_items!.push({ id: 'out', account_id: 'acc-1', platform: 'facebook', placement: 'feed', status: 'failed', deleted_at: deletedAt, prompt_context: { source: 'tournament', tournament_fixture_id: 'f-1' } });
    db.tables.publish_jobs!.push({ id: 'j', content_item_id: 'out', ...job });

    await generateFixtureContent(tournament as never, fixture as never);

    expect(db.tables.content_items!.map((row) => row.id)).toEqual(['out']);
  });

  it.each(['facebook', 'instagram'])('keeps the sentence with the teams and time on %s when the template has the link in it', async (platform) => {
    const db = seed();
    db.tables.tournaments![0]!.platforms = [platform];
    db.tables.tournaments![0]!.post_template = 'Watch {team_a} vs {team_b} on {date} at {time}, book at {booking_url}';

    await generateFixtureContent(tournament as never, fixture as never);

    expect(db.tables.content_variants![0]!.body).toContain('Watch England vs Croatia on Thursday 17 June at 8:00 PM');
  });
});
