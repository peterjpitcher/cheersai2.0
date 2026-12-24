import { nationsContentContractIssue } from '../_shared/nations-content-contract.ts';
import { coveredFixtureIds, expectedFixtureRevision } from '../_shared/tournament-roundup.ts';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

const FIXTURE_COLUMNS = 'content_revision, showing, screening_decision, broadcast_decision, broadcast_checked_at, screening_confirmed_at, teams_confirmed, planned_end_at, kick_off_at, match_state, booking_url';

const MANAGEMENT_ORIGIN = 'https://management.orangejelly.co.uk';

/**
 * The API key goes only to an allowed https origin. Mirrors
 * src/lib/management-app/base-url.ts, which this function cannot import: an extra
 * origin needs MANAGEMENT_APP_ALLOWED_ORIGINS set here as well as in the app.
 */
function isAllowedManagementUrl(url: URL): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const runtime = (globalThis as { Deno?: { env: { get(name: string): string | undefined } } }).Deno;
  const extra = (runtime?.env.get('MANAGEMENT_APP_ALLOWED_ORIGINS') ?? '').split(',').map(value => value.trim().replace(/\/+$/, ''));
  return url.origin === MANAGEMENT_ORIGIN || extra.includes(url.origin);
}

function londonDate(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

/**
 * Last delivery gate. A provider request already in flight cannot be recalled.
 * A match-day round-up passes only when every game it covers still passes, so a
 * change to any one game holds the whole post for review.
 */
export async function legacyTournamentContentIssue(db: SupabaseClient, accountId: string, context: Record<string, unknown> | null): Promise<string | null> {
  if (context?.source !== 'tournament') return null;
  try {
    const { data: tournament, error: tournamentError } = await db.from('tournaments').select('id, sport, status, updated_at').eq('id', context.tournament_id).eq('account_id', accountId).maybeSingle();
    if (tournamentError || !tournament) return 'Tournament unavailable. Review required.';
    if (tournament.sport !== 'rugby_union') return null;
    if (tournament.status !== 'active' || tournament.updated_at !== context.tournament_updated_at) return 'Tournament changed. Review and regenerate.';
    const fixtureIds = coveredFixtureIds(context);
    if (!fixtureIds.length) return 'Screening changed or ended. Review and regenerate.';
    const games: Array<{ kick: number; plannedEnd: number; showing: boolean; kickOffAt: string; bookingUrl: string | null }> = [];
    for (const fixtureId of fixtureIds) {
      const { data: fixture, error: fixtureError } = await db.from('tournament_fixtures').select(FIXTURE_COLUMNS).eq('id', fixtureId).eq('tournament_id', tournament.id).maybeSingle();
      if (fixtureError || !fixture || fixture.content_revision !== expectedFixtureRevision(context, fixtureId) || fixture.screening_decision === 'not_showing' || (fixture.showing !== true && fixture.screening_decision !== 'confirmed') || fixture.broadcast_decision !== 'confirmed' || !fixture.teams_confirmed || !['scheduled','in_progress'].includes(fixture.match_state)) return 'Screening changed or ended. Review and regenerate.';
      if (fixture.showing === true && (!fixture.broadcast_checked_at || !fixture.screening_confirmed_at)) return 'Screening approval is unavailable. Review required.';
      const kick = Date.parse(fixture.kick_off_at);
      const plannedEnd = fixture.planned_end_at ? Date.parse(fixture.planned_end_at) : fixture.showing === true ? kick + 120 * 60_000 : NaN;
      if (!Number.isFinite(kick) || !Number.isFinite(plannedEnd) || plannedEnd <= kick) return 'Screening timing is unavailable. Review required.';
      games.push({ kick, plannedEnd, showing: fixture.showing === true, kickOffAt: fixture.kick_off_at, bookingUrl: fixture.booking_url });
    }
    const date = londonDate(games[0].kickOffAt);
    if (games.some(game => londonDate(game.kickOffAt) !== date)) return 'Screening changed or ended. Review and regenerate.';
    const { data: connection, error: connectionError } = await db.from('management_app_connections').select('base_url, api_key, enabled').eq('account_id', accountId).maybeSingle();
    if (connectionError || !connection?.enabled || !connection.api_key) return 'Opening and kitchen times unavailable. Review required.';
    const contractIssue = nationsContentContractIssue(context, String(context.tournament_fixture_id), date, games[0].bookingUrl);
    if (contractIssue) return contractIssue;
    const url = new URL('/api/business/screening-hours', connection.base_url);
    if (!isAllowedManagementUrl(url)) return 'Management connection invalid. Review required.';
    url.searchParams.set('dates', date);
    const response = await fetch(url, { headers: { 'X-API-Key': connection.api_key }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) return 'Opening and kitchen times unavailable. Review required.';
    const payload = await response.json();
    const days = payload?.data?.days;
    if (payload?.success !== true || payload?.data?.schemaVersion !== 1 || payload?.data?.timezone !== 'Europe/London' || !Array.isArray(days) || days.length !== 1 || days[0].date !== date || days[0].state !== 'open' || !context.screening_hours_fingerprint || days[0].fingerprint !== context.screening_hours_fingerprint) return 'Opening or kitchen times changed. Review and regenerate.';
    const open = Date.parse(days[0].bar?.startAt ?? '');
    const close = Date.parse(days[0].bar?.endAt ?? '');
    for (const game of games) {
      const end = game.showing ? Math.min(game.plannedEnd, close) : game.plannedEnd;
      if (!Number.isFinite(open) || !Number.isFinite(close) || end <= Math.max(open, game.kick) || end > close || end <= Date.now()) return 'Screening changed or ended. Review and regenerate.';
    }
    return null;
  } catch { return 'Screening facts unavailable. Review required.'; }
}
