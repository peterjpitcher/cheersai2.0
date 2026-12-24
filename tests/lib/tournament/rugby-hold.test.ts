import { describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';
import { postMatchesFixture, rugbyFixtureFacts } from '../../../supabase/functions/_shared/tournament-facts';
import { legacyTournamentContentIssue } from '../../../supabase/functions/publish-queue/tournament-freshness';

/** A rugby post is held when something it says changes, and for no other save. */

const projected = vi.hoisted(() => vi.fn());
vi.mock('@/lib/tournament/screening-service', () => ({ projectTournamentFixtures: projected }));

import { invalidateFixtureContent } from '@/lib/tournament/content-freshness';
import { saveRugbyFixture } from '@/lib/tournament/screening-mutation';

const row: Row = {
  id: 'f-1', tournament_id: 't-1', content_revision: 3, team_a: 'England', team_b: 'Japan', teams_confirmed: true,
  kick_off_at: '2027-11-14T16:40:00+00:00', planned_end_at: null, showing: true, screening_decision: 'unconfirmed',
  broadcast_decision: 'confirmed', match_state: 'scheduled', booking_url: null, screen_label: 'Main', commentary: 'on',
  venue_city: 'London',
};
const fixture = {
  id: 'f-1', tournamentId: 't-1', contentRevision: 3, teamA: 'England', teamB: 'Japan', teamsConfirmed: true,
  kickOffAt: '2027-11-14T16:40:00Z', plannedEndAt: null, showing: true, screeningDecision: 'unconfirmed' as const,
  broadcastDecision: 'confirmed' as const, matchState: 'scheduled' as const, bookingUrl: null, screenLabel: 'Main',
  commentary: 'on' as const, contentGenerated: true,
};
const written = { source: 'tournament', tournament_id: 't-1', tournament_fixture_id: 'f-1', screening_revision: 3 };

describe('what holds a rugby post', () => {
  it('ignores a later revision when nothing the post says has changed', () => {
    const context = { ...written, fixture_facts: { 'f-1': rugbyFixtureFacts(row) } };
    expect(postMatchesFixture(context, 'f-1', { ...row, content_revision: 9, venue_city: 'Paris' })).toBe(true);
  });

  it.each([
    ['teams', { team_b: 'Fiji' }],
    ['time', { kick_off_at: '2027-11-14T19:10:00+00:00' }],
    ['showing', { showing: false }],
    ['screen', { screen_label: 'Garden' }],
    ['booking link', { booking_url: 'https://www.the-anchor.pub/book-table?utm_source=x' }],
    ['round on the picture', { round: 'final' }],
    ['group on the picture', { group_name: 'Pool B' }],
  ])('holds it when the %s changes', (_name, change) => {
    const context = { ...written, fixture_facts: { 'f-1': rugbyFixtureFacts(row) } };
    expect(postMatchesFixture(context, 'f-1', { ...row, ...change })).toBe(false);
  });

  it('compares only what a post recorded', () => {
    const earlier = JSON.stringify((JSON.parse(rugbyFixtureFacts(row)) as unknown[]).slice(0, 12));
    const context = { ...written, fixture_facts: { 'f-1': earlier } };

    expect(postMatchesFixture(context, 'f-1', { ...row, round: 'final' })).toBe(true);
    expect(postMatchesFixture(context, 'f-1', { ...row, team_b: 'Fiji' })).toBe(false);
  });

  it('judges a post written before this by the revision', () => {
    expect(postMatchesFixture(written, 'f-1', row)).toBe(true);
    expect(postMatchesFixture(written, 'f-1', { ...row, content_revision: 4 })).toBe(false);
  });

  it('is not held by the sender because the tournament was saved again', async () => {
    const db = filteringDb({
      tournaments: [{ id: 't-1', account_id: 'acc-1', sport: 'rugby_union', status: 'active', updated_at: 'later' }],
      tournament_fixtures: [{ ...row, showing: false, screening_decision: 'not_showing' }],
    });
    const context = { ...written, tournament_updated_at: 'earlier' };

    // It gets past the tournament and is judged on the game itself.
    expect(await legacyTournamentContentIssue(db.client as never, 'acc-1', context)).toBe('Screening changed or ended. Review and regenerate.');
  });
});

describe('saving a rugby game', () => {
  const tournament = { id: 't-1', accountId: 'acc-1', sport: 'rugby_union' };
  const seed = () => filteringDb({
    tournament_fixtures: [{ ...row, content_generated: true }],
    content_items: [{ id: 'p-1', account_id: 'acc-1', status: 'scheduled', platform: 'facebook', placement: 'feed', deleted_at: null, scheduled_for: null, prompt_context: written }],
    publish_jobs: [{ id: 'j-1', account_id: 'acc-1', content_item_id: 'p-1', status: 'queued', error_code: null }],
    platform_send_jobs: [], gbp_posts: [],
  });
  projected.mockResolvedValue([{ screening: { status: 'confirmed_full', canBookForScreening: true } }]);
  const save = (db: ReturnType<typeof seed>, change: Record<string, unknown>, confirmed = true, columns: Record<string, unknown> = {}) => saveRugbyFixture(
    db.client as never, tournament as never, fixture as never, { ...fixture, ...change } as never, columns, 3, confirmed ? { confirmed, postIds: ['p-1'] } : {},
  );

  it('leaves the posts scheduled, and notes what they were written from, when nothing changes', async () => {
    const db = seed();

    await save(db, { venueCity: 'Paris' });

    expect(db.tables.content_items![0]!.status).toBe('scheduled');
    expect(db.tables.publish_jobs![0]!.status).toBe('queued');
    expect(db.tables.tournament_fixtures![0]!.content_generated).toBe(true);
    expect(db.tables.content_items![0]!.prompt_context).toMatchObject({ fixture_facts: { 'f-1': expect.any(String) } });
  });

  it('asks before holding, then holds', async () => {
    const db = seed();

    const asked = await save(db, { teamB: 'Fiji' }, false, { team_b: 'Fiji' });
    expect(asked.needsConfirm?.title).toBe('Hold 1 unsent post?');

    expect(db.tables.tournament_fixtures![0]!.team_b).toBe('Japan');

    const agreed = seed();
    await save(agreed, { teamB: 'Fiji' }, true, { team_b: 'Fiji' });
    expect(agreed.tables.content_items![0]!.status).toBe('draft');
    expect(agreed.tables.publish_jobs![0]).toMatchObject({ status: 'failed', error_code: 'SCREENING_REVIEW_REQUIRED' });
  });
});

describe('holding the posts of a changed game', () => {
  it('leaves alone anything that was sent, is being sent or may have been', async () => {
    const item = (id: string, status: string): Row => ({ id, account_id: 'acc-1', status, deleted_at: null, prompt_context: written });
    const job = (id: string, content: string, status: string, error: string | null = null): Row => ({ id, account_id: 'acc-1', content_item_id: content, status, error_code: error });
    const db = filteringDb({
      content_items: [item('posted', 'posted'), item('sending', 'publishing'), item('taken', 'scheduled'), item('unconfirmed', 'failed'), item('waiting', 'scheduled')],
      publish_jobs: [
        job('j-1', 'taken', 'in_progress'),
        job('j-2', 'unconfirmed', 'failed', 'SEND_UNCONFIRMED'),
        job('j-3', 'waiting', 'queued'),
      ],
      platform_send_jobs: [], gbp_posts: [],
    });

    await invalidateFixtureContent(db.client as never, 'acc-1', 'f-1');

    expect(db.tables.content_items!.map((row) => row.status)).toEqual(['posted', 'publishing', 'scheduled', 'failed', 'draft']);
    expect(db.tables.publish_jobs!.map((row) => row.error_code)).toEqual([null, 'SEND_UNCONFIRMED', 'SCREENING_REVIEW_REQUIRED']);
  });

  it('does not hold a post that starts sending while it is being held', async () => {
    const db = filteringDb({
      content_items: [{ id: 'p-1', account_id: 'acc-1', status: 'scheduled', deleted_at: null, prompt_context: written }],
      publish_jobs: [{ id: 'j-1', account_id: 'acc-1', content_item_id: 'p-1', status: 'queued', error_code: null }],
      platform_send_jobs: [], gbp_posts: [],
    });
    // The sender takes the post after it was read and before it is written.
    const client = { from: (table: string) => {
      if (table === 'publish_jobs') db.tables.content_items![0]!.status = 'publishing';
      return db.client.from(table);
    } };

    await invalidateFixtureContent(client as never, 'acc-1', 'f-1');

    expect(db.tables.content_items![0]!.status).toBe('publishing');
    expect(db.tables.publish_jobs![0]!.status).toBe('queued');
  });
});
