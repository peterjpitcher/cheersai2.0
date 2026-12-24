import type { TournamentFixture } from '@/types/tournament';

/** A fixture under its database column names, as the shared comparisons read it. */
export function fixtureRow(fixture: TournamentFixture): Record<string, unknown> {
  return {
    team_a: fixture.teamA,
    team_b: fixture.teamB,
    teams_confirmed: fixture.teamsConfirmed,
    kick_off_at: fixture.kickOffAt,
    planned_end_at: fixture.plannedEndAt,
    showing: fixture.showing,
    screening_decision: fixture.screeningDecision,
    broadcast_decision: fixture.broadcastDecision,
    match_state: fixture.matchState,
    booking_url: fixture.bookingUrl,
    screen_label: fixture.screenLabel,
    commentary: fixture.commentary,
    content_revision: fixture.contentRevision,
    round: fixture.round,
    group_name: fixture.groupName,
  };
}

/** What a football post's wording is built from. */
export function footballFacts(row: Record<string, unknown>): string {
  return JSON.stringify([
    row.team_a,
    row.team_b,
    row.teams_confirmed === true,
    Date.parse(String(row.kick_off_at)),
    row.round,
    row.group_name || null,
    row.showing === true,
    row.booking_url || null,
  ]);
}
