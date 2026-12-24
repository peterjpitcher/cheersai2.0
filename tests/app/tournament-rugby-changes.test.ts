import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';
import { legacyTournamentContentIssue } from '../../supabase/functions/publish-queue/tournament-freshness';

/** What a rugby change says it will do to posts, and what an import and the sender read. */

const context = vi.hoisted(() => ({ value: undefined as unknown, client: undefined as unknown }));
const rebuilt = vi.hoisted(() => vi.fn(async () => []));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: async () => context.value }));
vi.mock('@/lib/billing/entitlement-server', () => ({ assertEntitled: vi.fn(), requireEntitledContext: async () => context.value }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => context.client }));
vi.mock('@/lib/tournament/screening-service', () => ({
  lateFinishPolicyFor: () => undefined,
  projectTournamentFixtures: async () => [{ screening: { status: 'confirmed_full', canBookForScreening: true, canGenerateTeamPromotion: true } }],
}));
vi.mock('@/lib/tournament/generate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tournament/generate')>()),
  regenerateMatchDay: rebuilt,
}));

import { importFixtures, toggleFixtureShowing, updateFixture } from '@/app/actions/tournament';

const written = { source: 'tournament', tournament_id: 't-1', tournament_fixture_id: 'f-1', screening_revision: 3 };
const game: Row = {
  id: 'f-1', tournament_id: 't-1', match_number: 1, round: 'group_stage', group_name: 'Pool A', import_key: 'eng-jpn',
  team_a: 'England', team_b: 'Japan', teams_confirmed: true, showing: true, content_generated: true, content_revision: 3,
  kick_off_at: '2027-11-14T16:40:00Z', match_state: 'scheduled', screening_decision: 'unconfirmed', broadcast_decision: 'confirmed',
};

function seed() {
  const db = filteringDb({
    tournaments: [{ id: 't-1', account_id: 'acc-1', sport: 'rugby_union', status: 'active', platforms: ['facebook'] }],
    tournament_fixtures: [{ ...game }],
    content_items: [{ id: 'draft-1', account_id: 'acc-1', status: 'draft', platform: 'facebook', placement: 'feed', deleted_at: null, scheduled_for: null, prompt_context: written }],
    publish_jobs: [], platform_send_jobs: [], gbp_posts: [],
  });
  context.client = db.client;
  context.value = { supabase: db.client, accountId: 'acc-1', features: {} };
  return db;
}

beforeEach(() => vi.clearAllMocks());

describe('hiding a rugby game', () => {
  it('says its posts will be replaced, not held, and lists drafts too', async () => {
    const db = seed();
    rebuilt.mockImplementationOnce(async () => { db.tables.content_items!.splice(0); return []; });

    const asked = await toggleFixtureShowing('t-1', 'f-1', false);

    expect(asked.needsConfirm?.title).toBe('Replace 1 unsent post?');
    expect(asked.needsConfirm?.description).toContain('New ones are made straight away');
    expect(asked.needsConfirm?.description).toContain('Facebook post (no time set)');
    expect(rebuilt).not.toHaveBeenCalled();

    const done = await toggleFixtureShowing('t-1', 'f-1', false, { confirmed: true, postIds: ['draft-1'] });

    expect(done.notice).toContain('1 unsent post removed');
    expect(rebuilt).toHaveBeenCalledOnce();
  });

  const second = { id: 'sent-late', account_id: 'acc-1', status: 'scheduled', platform: 'facebook', placement: 'story', deleted_at: null, scheduled_for: null, prompt_context: written };

  it('says which post is still there after the rebuild', async () => {
    const db = seed();
    db.tables.content_items!.push({ ...second });
    rebuilt.mockImplementationOnce(async () => { db.tables.content_items!.splice(0, 1); return []; });

    const done = await toggleFixtureShowing('t-1', 'f-1', false, { confirmed: true, postIds: ['draft-1', 'sent-late'] });

    expect(done.notice).toBe('1 unsent post removed. New ones were made for any other games showing on the days affected. 1 post had already started sending and may show the old details.');
  });

  it('counts a draft and a scheduled post as held, neither as sending', async () => {
    const db = seed();
    db.tables.content_items!.push({ ...second });

    const done = await updateFixture('t-1', 'f-1', {
      teamA: 'England', teamB: 'Japan', teamsConfirmed: true, showing: true, bookingUrl: '',
      kickOffAt: '2027-11-14T18:40:00Z', contentRevision: 3,
    }, { confirmed: true, postIds: ['draft-1', 'sent-late'] });

    expect(done).toEqual({ success: true, notice: '2 unsent posts held. Generate them again when you are ready.' });
  });

  it('lists what is cleared on the day a moved game has left as well', async () => {
    const db = seed();
    db.tables.tournament_fixtures!.push({ ...game, id: 'f-2', match_number: 2, import_key: 'wal-fij', kick_off_at: '2027-11-07T14:10:00Z' });
    db.tables.content_items!.push({
      id: 'old-day', account_id: 'acc-1', status: 'scheduled', platform: 'facebook', placement: 'feed', deleted_at: null, scheduled_for: null,
      // The round-up for the 7th still lists the game now on the 14th.
      prompt_context: { ...written, tournament_fixture_id: 'f-2', roundup_fixture_ids: ['f-2', 'f-1'], eventStart: '2027-11-07T14:10:00Z' },
    }, {
      id: 'old-day-2', account_id: 'acc-1', status: 'scheduled', platform: 'facebook', placement: 'story', deleted_at: null, scheduled_for: null,
      prompt_context: { ...written, tournament_fixture_id: 'f-2', eventStart: '2027-11-07T14:10:00Z' },
    });

    const asked = await toggleFixtureShowing('t-1', 'f-1', false);

    expect([...asked.needsConfirm!.postIds].sort()).toEqual(['draft-1', 'old-day', 'old-day-2']);
  });
});

describe('a rugby import with no teams_confirmed column', () => {
  it('keeps what was saved', async () => {
    const db = seed();
    db.tables.content_items!.length = 0;

    const result = await importFixtures('t-1', [{ importKey: 'eng-jpn', matchNumber: 1, round: 'group_stage', teamA: 'England', teamB: 'Japan', kickOffAt: '2027-11-14T16:40:00Z' }]);

    expect(result.errors).toEqual([]);
    expect(db.tables.tournament_fixtures![0]!.teams_confirmed).toBe(true);
  });
});

describe('the sender', () => {
  it('reads every fact a rugby post records', async () => {
    const db = seed();
    const selected: string[] = [];
    const client = { from: (table: string) => {
      const query = db.client.from(table) as Record<string, (columns: string) => unknown>;
      if (table !== 'tournament_fixtures') return query;
      return { select: (columns: string) => { selected.push(columns); return query.select!(columns); } };
    } };

    await legacyTournamentContentIssue(client as never, 'acc-1', written);

    for (const column of ['team_a', 'team_b', 'kick_off_at', 'screen_label', 'commentary', 'round', 'group_name']) {
      expect(selected[0]!.split(', ')).toContain(column);
    }
  });
});
