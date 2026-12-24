import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

/** Generate all holds the games of a round-up it clears, and reports a day it cannot rebuild. */

const state = vi.hoisted(() => ({ client: undefined as unknown }));
const screening = vi.hoisted(() => vi.fn());

vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: vi.fn(async () => []) }));
vi.mock('@/lib/tournament/overlay', () => ({ compositeOverlay: vi.fn() }));
vi.mock('@/lib/tournament/screening-service', () => ({
  lateFinishPolicyFor: () => undefined,
  projectTournamentFixtures: screening,
}));

import { bulkGenerateContent, clearStaleRoundups, regenerateMatchDay } from '@/lib/tournament/generate';

vi.spyOn(console, 'log').mockImplementation(() => undefined);
vi.spyOn(console, 'error').mockImplementation(() => undefined);

const tournament = {
  id: 't-1', accountId: 'acc-1', sport: 'rugby_union' as const, name: 'Cup', status: 'active' as const,
  platforms: ['facebook' as const], baseImageSquareId: 'square', baseImageStoryId: null, postLeadHours: 24,
};

const game = (id: string, kickOffAt: string, content_generated: boolean) => ({
  id, tournament_id: 't-1', match_number: 1, round: 'group_stage', group_name: null, team_a: 'England', team_b: 'Japan',
  teams_confirmed: true, showing: true, content_generated, kick_off_at: kickOffAt, generation_claimed_at: null as string | null,
});

function seed() {
  const db = filteringDb({
    tournaments: [{ id: 't-1', account_id: 'acc-1', sport: 'rugby_union', status: 'active' }],
    // "moved" left the 7th for the 14th and has its posts; "stayed" is still on the 7th.
    tournament_fixtures: [game('moved', '2027-11-14T16:40:00Z', false), game('stayed', '2027-11-07T14:10:00Z', true)],
    content_items: [{ id: 'old-roundup', account_id: 'acc-1', status: 'scheduled', deleted_at: null, prompt_context: { source: 'tournament', tournament_id: 't-1', roundup_fixture_ids: ['stayed', 'moved'], eventStart: '2027-11-07T14:10:00Z' } }],
    link_in_bio_profiles: [{ account_id: 'acc-1', display_name: 'The Red Lion', booking_url: 'https://www.the-anchor.pub/book', theme: {} }],
    accounts: [{ id: 'acc-1', display_name: 'Red Lion' }],
    content_variants: [], publish_jobs: [], platform_send_jobs: [], gbp_posts: [], media_assets: [{ id: 'square', account_id: 'acc-1', storage_path: 'base.jpg' }],
  });
  state.client = { ...db.client, storage: { from: () => ({ download: async () => ({ data: new Blob(['base']), error: null }), remove: async () => ({ error: null }) }) } };
  return db;
}

const fixtures = () => [
  { id: 'moved', kickOffAt: '2027-11-14T16:40:00Z', contentGenerated: false },
  { id: 'stayed', kickOffAt: '2027-11-07T14:10:00Z', contentGenerated: true },
].map((row) => ({ ...row, showing: true, teamsConfirmed: true })) as never;

beforeEach(() => {
  screening.mockReset();
  screening.mockRejectedValue(new Error('screening unavailable'));
});

describe('generating all of a rugby tournament', () => {
  it('removes nothing while another run holds one of the games', async () => {
    const db = seed();
    db.tables.tournament_fixtures![1]!.generation_claimed_at = new Date().toISOString();

    await expect(bulkGenerateContent(tournament as never, fixtures())).rejects.toThrow('already being created');

    expect(db.tables.content_items).toHaveLength(1);
  });

  it('reports every game of a day it could not rebuild, and what it removed', async () => {
    seed();

    const result = await bulkGenerateContent(tournament as never, fixtures());

    expect(result.errors.map((error) => error.fixtureId)).toContain('stayed');
    expect(result.errors.find((error) => error.fixtureId === 'stayed')!.error).toContain('1 unsent post removed');
  });
});

describe('clearing a round-up a game has left', () => {
  it('reads the games again once it holds them', async () => {
    const db = seed();
    const client = state.client as { from: (name: string) => Record<string, (...args: unknown[]) => unknown> };
    // The game is moved back to the 7th just as the claim is written.
    const moving = { from: (name: string) => {
      const query = client.from(name);
      if (name !== 'tournament_fixtures') return query;
      const update = query.update!.bind(query);
      query.update = (...args: unknown[]) => {
        db.tables.tournament_fixtures![0]!.kick_off_at = '2027-11-07T16:40:00Z';
        return update(...args);
      };
      return query;
    } };

    await clearStaleRoundups(moving as never, tournament as never, fixtures());

    expect(db.tables.content_items).toHaveLength(1);
  });
});

describe('regenerating a rugby day', () => {
  it('says what it had removed when it then fails', async () => {
    const db = seed();
    screening.mockReset();
    screening.mockResolvedValue([{ screening: { canGenerateTeamPromotion: false } }]);
    db.fail({ table: 'tournament_fixtures', operation: 'update', when: (payload) => payload.content_generated === false });

    await expect(regenerateMatchDay(tournament as never, (fixtures() as Array<never>)[1]!))
      .rejects.toThrow('1 unsent post removed');
  });
});

