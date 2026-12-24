import { OwnerError } from '@/lib/errors/owner-message';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Tournament, TournamentFixture, FixtureScreeningFields } from '@/types/tournament';
import { getFixturesByTournament } from './queries';
import { projectTournamentFixtures } from './screening-service';
import { rugbyFixtureFacts } from '../../../supabase/functions/_shared/tournament-facts';
import { invalidateFixtureContent, recordFixtureFacts } from './content-freshness';
import { fixtureRow } from './facts';
import { affectedPosts, confirmationFor, idsOf, isAgreed, type Agreement, type Confirmation } from './impact';
import { areBothTeamsConfirmed } from './placeholder';

export async function prepareRugbyFixture(db: SupabaseClient, tournament: Tournament, candidate: TournamentFixture): Promise<Record<string, unknown>> {
  if (candidate.teamsConfirmed && !areBothTeamsConfirmed(candidate.teamA, candidate.teamB)) throw new OwnerError('Final opponents must be verified before confirming teams.');
  if (candidate.showing && !candidate.screeningConfirmedAt) candidate = { ...candidate, screeningConfirmedAt: new Date().toISOString() };
  const [projected] = await projectTournamentFixtures(db, tournament, [candidate]);
  if (candidate.screeningDecision === 'confirmed' && candidate.matchState !== 'finished' && candidate.matchState !== 'cancelled') {
    if (!projected.screening.canBookForScreening) throw new OwnerError(`Cannot confirm this screening: ${projected.screening.status}. Check channel, verification, screen allocation, planned end and existing opening hours.`);
    const others = await getFixturesByTournament(db, tournament.id);
    const collision = others.some(other => other.id !== candidate.id && other.matchState !== 'finished' && other.matchState !== 'cancelled' && other.screeningDecision === 'confirmed' && other.screenLabel?.trim().toLowerCase() === candidate.screenLabel?.trim().toLowerCase() && Date.parse(other.kickOffAt) < Date.parse(candidate.plannedEndAt!) && Date.parse(other.plannedEndAt ?? '') > Date.parse(candidate.kickOffAt));
    if (collision) throw new OwnerError('This screen already has a confirmed overlapping game. Allocate another screen after checking receiver capacity.');
    const commentaryCollision = candidate.commentary === 'on' && others.some(other => other.id !== candidate.id && other.matchState !== 'finished' && other.matchState !== 'cancelled' && other.screeningDecision === 'confirmed' && other.commentary === 'on' && Date.parse(other.kickOffAt) < Date.parse(candidate.plannedEndAt!) && Date.parse(other.plannedEndAt ?? '') > Date.parse(candidate.kickOffAt));
    if (commentaryCollision) throw new OwnerError('Another overlapping game already has commentary. Confirm the audio allocation first.');
  }
  const fields: Array<keyof FixtureScreeningFields> = ['importKey','roundNumber','finalPosition','plannedEndAt','matchState','screeningDecision','broadcastDecision','linearChannel','screenLabel','commentary','sourceUrl','sourceCheckedAt','broadcastCheckedAt','screeningConfirmedAt'];
  const terminal = candidate.matchState === 'finished' || candidate.matchState === 'cancelled' || candidate.screeningDecision === 'not_showing' || candidate.broadcastDecision === 'not_linear';
  const payload: Record<string, unknown> = { showing: !terminal && (candidate.showing === true || projected.screening.canBookForScreening), teams_confirmed: candidate.teamsConfirmed };
  for (const field of fields) if (candidate[field] !== undefined) payload[field.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`)] = candidate[field];
  return payload;
}

/**
 * Save a rugby game. Its posts are held only when something their wording uses
 * changes, and that is asked about before anything is saved. With
 * `replaceFixtureIds`, the caller rebuilds those games' posts straight after,
 * so the question says so and lists them.
 */
export async function saveRugbyFixture(
  db: SupabaseClient,
  tournament: Tournament,
  old: TournamentFixture,
  candidate: TournamentFixture,
  base: Record<string, unknown>,
  expectedRevision?: number,
  { replaceFixtureIds, ...agreement }: Agreement & { replaceFixtureIds?: string[] } = { replacing: true },
): Promise<{ needsConfirm?: Confirmation; changed: boolean; posts: number; postIds: string[]; started: number }> {
  if (expectedRevision !== undefined && expectedRevision !== old.contentRevision) throw new OwnerError('This fixture changed while you were editing. Reload before saving.');
  const payload = await prepareRugbyFixture(db, tournament, candidate);
  const before = fixtureRow(old);
  const changed = rugbyFixtureFacts(before) !== rugbyFixtureFacts({ ...before, ...base, ...payload });
  let posts = 0;
  let postIds: string[] = [];
  let started = 0;
  if (changed) {
    const found = await affectedPosts(db, tournament.accountId, replaceFixtureIds ?? [old.id]);
    // A post in the Trash is only held: the sender checks it again if it comes back.
    const going = replaceFixtureIds ? found : { live: found.live, binned: [] };
    posts = going.live.length;
    postIds = going.live.map(post => post.id);
    if (idsOf(going).length && !isAgreed(idsOf(going), agreement)) {
      return { needsConfirm: confirmationFor(going, replaceFixtureIds ? 'replace' : 'hold'), changed, posts, postIds, started };
    }
  }
  if (!changed) await recordFixtureFacts(db, tournament.accountId, old);

  const generated = !changed && old.contentGenerated === true;
  const { data, error } = await db.from('tournament_fixtures').update({ ...base, ...payload, content_revision: (old.contentRevision ?? 1) + 1, content_generated: generated }).eq('id', old.id).eq('tournament_id', tournament.id).eq('content_revision', old.contentRevision ?? 1).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new OwnerError('This fixture changed while saving. Reload before saving.');
  if (generated) {
    // The database clears this mark on any change; the game still has its posts.
    const { error: markError } = await db.from('tournament_fixtures').update({ content_generated: true }).eq('id', old.id).eq('tournament_id', tournament.id);
    if (markError) throw markError;
  }
  if (changed) {
    try {
      const held = await invalidateFixtureContent(db, tournament.accountId, old.id);
      // With a rebuild to follow, the caller counts what is left instead.
      if (!replaceFixtureIds && posts > held) started = posts - held;
    }
    catch { throw new OwnerError('Fixture saved, but pending posts could not be marked for review. Delivery is blocked by the changed revision. Reload and review pending posts.'); }
  }
  return { changed, posts, postIds, started };
}
