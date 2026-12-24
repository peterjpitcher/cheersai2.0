import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

/** Pressing Generate twice at once makes one set of posts, under the brand's own name. */

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: vi.fn(async () => []) }));
vi.mock('@/lib/tournament/overlay', () => ({ compositeOverlay: vi.fn(async () => Buffer.from('picture')) }));

import { generateFixtureContent } from '@/lib/tournament/generate';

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
    tournament_fixtures: [{ id: 'f-1', tournament_id: 't-1', content_generated: false, generation_claimed_at: null }],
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
  state.client = { ...db.client, storage };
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

    await generateFixtureContent(tournament as never, { ...fixture, bookingUrl: 'https://venue.example/final' } as never);

    expect(db.tables.content_variants![0]!.body).toContain('Book a table: https://venue.example/final');
  });

  it('refuses without a booking link and says where to add one', async () => {
    const db = seed(null);

    await expect(generateFixtureContent(tournament as never, fixture as never)).rejects.toThrow('Settings, under Link in bio');
    expect(db.tables.content_items).toHaveLength(0);
  });
});
