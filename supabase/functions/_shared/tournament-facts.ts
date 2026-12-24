/**
 * What a rugby post's wording is built from: teams, times, whether and how the
 * game is shown, and the booking link. A post is held when these change, not
 * for any other save. Shared by the app and the publish worker, and takes the
 * fixture's database column names so both build the same value.
 */

import { expectedFixtureRevision } from './tournament-roundup.ts';

type Row = Record<string, unknown>;

function time(value: unknown): number | null {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function rugbyFixtureFacts(row: Row): string {
  return JSON.stringify([
    text(row.team_a),
    text(row.team_b),
    row.teams_confirmed === true,
    time(row.kick_off_at),
    time(row.planned_end_at),
    row.showing === true,
    row.screening_decision === 'not_showing',
    text(row.broadcast_decision) ?? 'unconfirmed',
    row.match_state === 'finished' || row.match_state === 'cancelled',
    text(row.booking_url),
    text(row.screen_label),
    row.commentary === 'on' || row.commentary === 'off' ? row.commentary : null,
    // Printed on the picture. New entries only ever go on the end.
    text(row.round),
    text(row.group_name),
  ]);
}

/**
 * Whether a post still matches a game it covers. A post written before the facts
 * were recorded is judged by the game's content revision, as it always was.
 */
export function postMatchesFixture(promptContext: unknown, fixtureId: string, row: Row): boolean {
  const context = promptContext && typeof promptContext === 'object' ? promptContext as Row : null;
  const recorded = (context?.fixture_facts as Row | undefined)?.[fixtureId];
  if (typeof recorded === 'string') {
    // Only what the post recorded is compared, so adding a fact holds nothing.
    const then = JSON.parse(recorded) as unknown[];
    const now = JSON.parse(rugbyFixtureFacts(row)) as unknown[];
    return JSON.stringify(now.slice(0, then.length)) === recorded;
  }
  return row.content_revision === expectedFixtureRevision(context, fixtureId);
}
