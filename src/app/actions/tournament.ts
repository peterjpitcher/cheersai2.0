'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';

import { actionFailure } from '@/lib/actions/result';
import { requireFeatureContext } from '@/lib/auth/features';
import { OwnerError } from '@/lib/errors/owner-message';
import { mustRead } from '@/lib/supabase/read';
import { assertEntitled } from '@/lib/billing/entitlement-server';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { DEFAULT_TIMEZONE, MEDIA_BUCKET } from '@/lib/constants';
import {
  tournamentCreateSchema,
  tournamentUpdateSchema,
  fixtureCreateSchema,
  fixtureUpdateSchema,
  checkTournamentPreconditions,
} from '@/lib/tournament/validation';
import {
  getTournamentById,
  getFixtureById,
  getFixturesByTournament,
} from '@/lib/tournament/queries';
import {
  generateFixtureContent,
  bulkGenerateContent,
  deleteFixtureContentItems,
  removeListedPosts,
  countStillThere,
  gamesLeftBehind,
  matchDayKey,
  regenerateMatchDay,
  deleteUnsentContentForFixtures,
  removeLeftoverPictures,
} from '@/lib/tournament/generate';
import { redactId, tournamentDebug, tournamentDebugError } from '@/lib/tournament/debug';
import { areBothTeamsConfirmed } from '@/lib/tournament/placeholder';
import { prepareRugbyFixture, saveRugbyFixture } from '@/lib/tournament/screening-mutation';
import { CHANGE_BUSY, withGenerationClaim } from '@/lib/tournament/claim';
import { findContentCoveringFixture } from '@/lib/tournament/content-freshness';
import { readTournamentBrand } from '@/lib/tournament/brand';
import { fixtureRow, footballFacts } from '@/lib/tournament/facts';
import {
  affectedPosts,
  affectedTournamentPosts,
  confirmationFor,
  countPosts,
  idsOf,
  isAgreed,
  nothingRemoved,
  removedSummary,
  startedSentence,
  type Removed,
  type Affected,
  type Agreement,
  type Confirmation,
} from '@/lib/tournament/impact';
import { postMatchesFixture } from '../../../supabase/functions/_shared/tournament-facts';
import { coveredFixtureIds } from '../../../supabase/functions/_shared/tournament-roundup';
import { projectTournamentFixtures } from '@/lib/tournament/screening-service';
import { isInFlightStatus, isPublishedContentStatus, isPublishedJobStatus } from '@/lib/tournament/published-status';
import type { TournamentFixture } from '@/types/tournament';
import type { Tournament } from '@/types/tournament';
import { isMetaPlatform } from '@/lib/platforms/registry';
import { EDIT_REFUSALS, isLeftUnconfirmedJob, isUnconfirmedJob, readPublishJobs } from '@/lib/content/assert-editable';
import { getPublishReadinessIssues } from '@/lib/publishing/preflight';
import { DateTime } from 'luxon';
import { approveDraftContent, publishPlannerContentNow, updatePlannerContentSchedule } from '@/app/(app)/planner/actions';

/** The game or tournament stays, so pressing delete again can finish the job. */
const PICTURES_LEFT = 'We could not remove all the pictures, so nothing more was deleted. Please try again.';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------


async function buildConnectionsMap(
  accountId: string,
  platforms: string[],
): Promise<Record<string, boolean>> {
  const supabase = createServiceSupabaseClient();
  const connections: Record<string, boolean> = {};
  for (const platform of platforms) {
    const conn = await mustRead(
      supabase
        .from('social_connections')
        .select('id')
        .eq('account_id', accountId)
        .eq('provider', platform)
        .limit(1),
      'the connections for this tournament',
    );
    connections[platform] = (conn?.length ?? 0) > 0;
  }
  return connections;
}

/** Connections, images and the brand's booking link: what generating needs. */
async function generationPreconditions(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
  tournament: Tournament,
): Promise<ReturnType<typeof checkTournamentPreconditions>> {
  const connections = await buildConnectionsMap(accountId, tournament.platforms);
  const { problem } = await readTournamentBrand(supabase, accountId, tournament.sport);
  return checkTournamentPreconditions(tournament, connections, problem);
}

export interface TournamentChangeResult {
  success: boolean;
  error?: string;
  /** Nothing was changed: ask this, then call again with `confirmed`. */
  needsConfirm?: Confirmation;
  /** What happened to the posts, to show on screen. */
  notice?: string;
}

type ChangeOptions = Pick<Agreement, 'confirmed' | 'postIds'>;

/** Only the owner's answer is taken from a request. */
const answerOf = ({ confirmed, postIds }: ChangeOptions): Agreement => ({ confirmed, postIds });

const DUPLICATE_MATCH_NUMBER = 'A game with this match number already exists in this tournament.';

function removedNotice(removed: Removed): string {
  return `${removedSummary(removed)}${removed.live ? ' Generate new ones when you are ready.' : ''}`;
}

/** Said with an error that comes after posts have already gone. */
function alsoRemoved(removed: Removed): string {
  const said = removedSummary(removed);
  if (!said) return '';
  return ` ${said}${removed.live || removed.binned ? ' Generate new ones.' : ''}`;
}

/** Remove the listed posts, counting into `removed` as they go. */
async function removeAffected(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
  affected: Affected,
  removed: Removed,
): Promise<void> {
  await removeListedPosts(supabase, accountId, [...affected.live, ...affected.binned], removed);
}

/** What a rugby hold did, including any post that had started sending first. */
function heldNotice(posts: number, started: number): string {
  return [
    posts > started ? `${countPosts(posts - started)} held. Generate them again when you are ready.` : '',
    startedSentence(started),
  ].filter(Boolean).join(' ');
}

/**
 * Save a game. Unsent posts that no longer match it are removed (football) or
 * held (rugby), and that is asked about before anything is changed.
 */
async function applyFixtureSave(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  tournament: Tournament,
  fixture: TournamentFixture,
  updates: Record<string, unknown>,
  parsed: Record<string, unknown>,
  agreement: Agreement,
  /** Filled with what the save did to posts. */
  removed: Removed = nothingRemoved(),
): Promise<TournamentChangeResult> {
  if (tournament.sport === 'rugby_union') {
    const candidate = { ...fixture, ...parsed, bookingUrl: updates.booking_url, teamsConfirmed: updates.teams_confirmed } as TournamentFixture;
    const saved = await saveRugbyFixture(supabase, tournament, fixture, candidate, updates, parsed.contentRevision as number | undefined, agreement);
    if (saved.needsConfirm) return { success: false, needsConfirm: saved.needsConfirm };
    removed.started += saved.started;
    return { success: true, ...(saved.posts ? { notice: heldNotice(saved.posts, saved.started) } : {}) };
  }

  // A number already taken is refused before any post is touched.
  if (updates.match_number !== undefined && updates.match_number !== fixture.matchNumber) {
    const games = await getFixturesByTournament(supabase, tournament.id);
    if (games.some((game) => game.id !== fixture.id && game.matchNumber === updates.match_number)) {
      return { success: false, error: DUPLICATE_MATCH_NUMBER };
    }
  }

  const write = async (changes: Record<string, unknown>) => supabase
    .from('tournament_fixtures')
    .update(changes)
    .eq('id', fixture.id)
    .eq('tournament_id', tournament.id);
  const failed = (error: { code?: string }, removed = nothingRemoved()): TournamentChangeResult => {
    const result = error.code === '23505'
      ? { success: false as const, error: DUPLICATE_MATCH_NUMBER }
      : actionFailure(error, 'tournament action saveFixture', 'Could not save the game. Please try again.');
    return { ...result, error: `${result.error}${alsoRemoved(removed)}` };
  };

  const before = fixtureRow(fixture);
  if (footballFacts(before) === footballFacts({ ...before, ...updates })) {
    const { error } = await write(updates);
    return error ? failed(error) : { success: true };
  }

  // Held so that posts are not made from the old details while they change.
  return withGenerationClaim(supabase, [fixture.id], async () => {
    const affected = await affectedPosts(supabase, tournament.accountId, [fixture.id]);
    if (idsOf(affected).length && !isAgreed(idsOf(affected), agreement)) {
      return { success: false, needsConfirm: confirmationFor(affected, 'remove') };
    }
    // Removed first, so a failed save can never leave posts with old details queued.
    try {
      await removeAffected(supabase, tournament.accountId, affected, removed);
      const gone = removed.live + removed.binned > 0;
      const { error } = await write(gone ? { ...updates, content_generated: false } : updates);
      if (error) return failed(error, removed);
    } catch (err) {
      unstable_rethrow(err);
      return failed(err as { code?: string }, removed);
    }
    const said = removedSummary(removed);
    return { success: true, ...(said ? { notice: removedNotice(removed) } : {}) };
  }, CHANGE_BUSY);
}

function fixtureUpdates(parsed: ReturnType<typeof fixtureUpdateSchema.parse>): Record<string, unknown> {
  const updates: Record<string, unknown> = {
    team_a: parsed.teamA,
    team_b: parsed.teamB,
    teams_confirmed: parsed.teamsConfirmed && areBothTeamsConfirmed(parsed.teamA, parsed.teamB),
    showing: parsed.showing,
    showing_note: parsed.showingNote ?? null,
    // Sanitise empty bookingUrl to null
    booking_url: parsed.bookingUrl || null,
    kick_off_at: parsed.kickOffAt,
    updated_at: new Date().toISOString(),
  };
  if (parsed.matchNumber !== undefined) updates.match_number = parsed.matchNumber;
  if (parsed.round !== undefined) updates.round = parsed.round;
  if (parsed.groupName !== undefined) updates.group_name = parsed.groupName;
  if (parsed.venueCity !== undefined) updates.venue_city = parsed.venueCity;
  return updates;
}

// ---------------------------------------------------------------------------
// createTournament
// ---------------------------------------------------------------------------

export async function createTournament(
  input: unknown,
): Promise<{ success: boolean; error?: string; tournamentId?: string }> {
  try {
    const parsed = tournamentCreateSchema.parse(input);
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');

    const nowIso = new Date().toISOString();

    const { data, error } = await supabase
      .from('tournaments')
      .insert({
        account_id: accountId,
        sport: parsed.sport ?? 'football',
        name: parsed.name,
        slug: parsed.slug,
        post_template: parsed.postTemplate,
        house_rules_text: parsed.houseRulesText ?? null,
        platforms: parsed.platforms,
        post_lead_hours: parsed.postLeadHours,
        status: 'draft',
        updated_at: nowIso,
      })
      .select('id')
      .single();

    if (error) {
      // Unique constraint violation , duplicate slug for this account
      if (error.code === '23505') {
        return { success: false, error: 'A tournament with this web address name already exists.' };
      }
      return actionFailure(error, 'tournament action createTournament', 'Could not create the tournament. Please try again.');
    }

    revalidatePath('/tournaments');

    return { success: true, tournamentId: data.id };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action createTournament', 'Could not create the tournament. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// updateTournament
// ---------------------------------------------------------------------------

export async function updateTournament(
  tournamentId: string,
  input: unknown,
): Promise<{ success: boolean; error?: string }> {
  try {
    const parsed = tournamentUpdateSchema.parse(input);
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

    if (parsed.sport !== undefined && parsed.sport !== (tournament.sport ?? 'football')) return { success: false, error: 'Create a separate tournament to change sport.' };
    if (parsed.name !== undefined) updates.name = parsed.name;
    if (parsed.slug !== undefined) updates.slug = parsed.slug;
    if (parsed.postTemplate !== undefined) updates.post_template = parsed.postTemplate;
    if (parsed.houseRulesText !== undefined) updates.house_rules_text = parsed.houseRulesText;
    if (parsed.platforms !== undefined) updates.platforms = parsed.platforms;
    if (parsed.postLeadHours !== undefined) updates.post_lead_hours = parsed.postLeadHours;

    const { error } = await supabase
      .from('tournaments')
      .update(updates)
      .eq('id', tournamentId)
      .eq('account_id', accountId);

    if (error) {
      if (error.code === '23505') {
        return { success: false, error: 'A tournament with this web address name already exists.' };
      }
      return actionFailure(error, 'tournament action updateTournament', 'Could not save the tournament. Please try again.');
    }

    revalidatePath(`/tournaments/${tournamentId}`);
    revalidatePath('/tournaments');

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action updateTournament', 'Could not save the tournament. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// updateTournamentStatus
// ---------------------------------------------------------------------------

export async function updateTournamentStatus(
  tournamentId: string,
  status: Tournament['status'],
  options: ChangeOptions = {},
): Promise<TournamentChangeResult> {
  const agreement = answerOf(options);
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const setStatus = async () => supabase
      .from('tournaments')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', tournamentId)
      .eq('account_id', accountId);
    const done = (notice?: string): TournamentChangeResult => {
      revalidatePath(`/tournaments/${tournamentId}`);
      revalidatePath('/tournaments');
      return { success: true, ...(notice ? { notice } : {}) };
    };
    const failed = (error: unknown) => actionFailure(error, 'tournament action updateTournamentStatus', 'Could not change the tournament status. Please try again.');

    if (status === 'active') {
      const { error } = await setStatus();
      return error ? failed(error) : done();
    }

    // Posts of a draft or archived tournament must not go out, and none may be
    // made while it changes.
    const fixtureIds = (await getFixturesByTournament(supabase, tournamentId)).map((fixture) => fixture.id);
    return await withGenerationClaim(supabase, fixtureIds, async () => {
      const affected = await affectedTournamentPosts(supabase, accountId, tournamentId);
      if (idsOf(affected).length && !isAgreed(idsOf(affected), agreement)) {
        return { success: false, needsConfirm: confirmationFor(affected, 'remove') };
      }
      const removed = nothingRemoved();
      try {
        await removeAffected(supabase, accountId, affected, removed);
        if (removed.live + removed.binned > 0) {
          // Games with a published post can be generated again for the rest.
          const { error: markError } = await supabase
            .from('tournament_fixtures')
            .update({ content_generated: false })
            .eq('tournament_id', tournamentId);
          if (markError) throw markError;
        }
        const { error } = await setStatus();
        if (error) throw error;
      } catch (err) {
        unstable_rethrow(err);
        return { success: false, error: `${failed(err).error}${alsoRemoved(removed)}` };
      }
      return done(removedSummary(removed) ? removedNotice(removed) : undefined);
    }, CHANGE_BUSY);
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action updateTournamentStatus', 'Could not change the tournament status. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// createFixture
// ---------------------------------------------------------------------------

export async function createFixture(
  tournamentId: string,
  input: unknown,
): Promise<{ success: boolean; error?: string; fixtureId?: string }> {
  try {
    const parsed = fixtureCreateSchema.parse(input);
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const bookingUrl = parsed.bookingUrl === '' ? null : (parsed.bookingUrl ?? null);
    const teamsConfirmed = tournament.sport === 'rugby_union' ? parsed.teamsConfirmed === true && areBothTeamsConfirmed(parsed.teamA, parsed.teamB) : areBothTeamsConfirmed(parsed.teamA, parsed.teamB);
    const rugbyFields = tournament.sport === 'rugby_union' ? await prepareRugbyFixture(supabase, tournament, { ...parsed, id: '', tournamentId, teamsConfirmed, bookingUrl, contentGenerated: false, groupName: parsed.groupName ?? null, venueCity: parsed.venueCity ?? null, showingNote: parsed.showingNote ?? null, createdAt: '', updatedAt: '' } as TournamentFixture) : {};

    const { data, error } = await supabase
      .from('tournament_fixtures')
      .insert({
        ...rugbyFields,
        tournament_id: tournamentId,
        match_number: parsed.matchNumber,
        round: parsed.round,
        group_name: parsed.groupName ?? null,
        team_a: parsed.teamA,
        team_b: parsed.teamB,
        teams_confirmed: teamsConfirmed,
        kick_off_at: parsed.kickOffAt,
        venue_city: parsed.venueCity ?? null,
        showing: tournament.sport === 'rugby_union' ? rugbyFields.showing : parsed.showing,
        showing_note: parsed.showingNote ?? null,
        booking_url: bookingUrl,
      })
      .select('id')
      .single();

    if (error) {
      if (error.code === '23505') {
        return { success: false, error: DUPLICATE_MATCH_NUMBER };
      }
      return actionFailure(error, 'tournament action createFixture', 'Could not add the game. Please try again.');
    }

    revalidatePath(`/tournaments/${tournamentId}`);

    return { success: true, fixtureId: data.id };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action createFixture', 'Could not add the game. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// deleteFixture
// ---------------------------------------------------------------------------

export async function deleteFixture(
  tournamentId: string,
  fixtureId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const fixture = await getFixtureById(supabase, fixtureId, tournamentId);
    if (!fixture) return { success: false, error: 'Game not found' };

    // Sent posts stay as history and unsent ones go. A rugby round-up covers the
    // whole day, so that day is then rebuilt for the games that remain.
    // A plain save clears contentGenerated but leaves the day's round-up in
    // place, so whether posts cover this game is checked, not only the flag.
    const rugby = tournament.sport === 'rugby_union';
    let hasPosts = false;
    const refused = await withGenerationClaim(supabase, [fixtureId], async () => {
      hasPosts = fixture.contentGenerated
        || (await findContentCoveringFixture(supabase, accountId, fixtureId)).length > 0;
      if (hasPosts) {
        await deleteFixtureContentItems(supabase, fixtureId, accountId, true /* onlyUnpublished: sent posts stay */);
      }

      if (!(await removeLeftoverPictures(supabase, accountId, tournamentId, fixtureId))) {
        return { success: false as const, error: PICTURES_LEFT };
      }

      const { error } = await supabase
        .from('tournament_fixtures')
        .delete()
        .eq('id', fixtureId)
        .eq('tournament_id', tournamentId);

      if (error) return actionFailure(error, 'tournament action deleteFixture', 'Could not delete the game. Please try again.');
      return null;
    }, CHANGE_BUSY);
    if (refused) return refused;

    revalidatePath(`/tournaments/${tournamentId}`);

    if (rugby && hasPosts) {
      const sameDay = (await getFixturesByTournament(supabase, tournamentId))
        .find(other => matchDayKey(other.kickOffAt) === matchDayKey(fixture.kickOffAt));
      try {
        if (sameDay) await regenerateMatchDay(tournament, sameDay);
      } catch (err) {
        unstable_rethrow(err);
        return { success: false, error: `Game deleted, but that day's round-up could not be rebuilt: ${actionFailure(err, 'tournament action deleteFixture', 'something went wrong.').error} Use Generate on another game that day.` };
      }
    }

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action deleteFixture', 'Could not delete the game. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// updateFixture
// ---------------------------------------------------------------------------

export async function updateFixture(
  tournamentId: string,
  fixtureId: string,
  input: unknown,
  options: ChangeOptions = {},
): Promise<TournamentChangeResult> {
  try {
    const parsed = fixtureUpdateSchema.parse(input);
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const fixture = await getFixtureById(supabase, fixtureId, tournamentId);
    if (!fixture) return { success: false, error: 'Game not found' };

    const result = await applyFixtureSave(supabase, tournament, fixture, fixtureUpdates(parsed), parsed, answerOf(options));
    if (result.success) revalidatePath(`/tournaments/${tournamentId}`);
    return result;
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action updateFixture', 'Could not save the game. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// saveAndGenerateFixture
// ---------------------------------------------------------------------------

export async function saveAndGenerateFixture(
  tournamentId: string,
  fixtureId: string,
  input: unknown,
): Promise<{ success: boolean; error?: string; preconditionErrors?: string[]; saved?: boolean; notice?: string }> {
  let gameSaved = false;
  // What a football save did to posts, which a later failure must still say.
  let savedNotice = '';
  const stopped = (error: string) => ({ success: false as const, error: [error, savedNotice].filter(Boolean).join(' '), ...(gameSaved ? { saved: true } : {}) });
  try {
    const parsed = fixtureUpdateSchema.parse(input);
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const fixture = await getFixtureById(supabase, fixtureId, tournamentId);
    if (!fixture) return { success: false, error: 'Game not found' };

    const { ready, missing } = await generationPreconditions(supabase, accountId, tournament);
    if (!ready) {
      return { success: false, preconditionErrors: missing, error: missing.join(', ') };
    }

    // Asking to generate is asking for the posts to be replaced, so no question here.
    const touched = nothingRemoved();
    const saved = await applyFixtureSave(supabase, tournament, fixture, fixtureUpdates(parsed), parsed, { replacing: true }, touched);
    if (!saved.success) return { success: false, error: saved.error };
    gameSaved = true;
    const started = startedSentence(touched.started);
    // A rugby save only holds posts, which generating then replaces.
    savedNotice = tournament.sport === 'rugby_union' ? started : saved.notice ?? '';
    revalidatePath(`/tournaments/${tournamentId}`);

    // Re-fetch the saved fixture for generation
    const savedFixture = await getFixtureById(supabase, fixtureId, tournamentId);
    if (!savedFixture) return stopped('Game not found after save');
    if (!savedFixture.showing) {
      return stopped('Mark the game as showing before generating posts.');
    }
    if (!savedFixture.teamsConfirmed) {
      return stopped('Teams must be confirmed before content can be generated.');
    }

    // Rugby posts once per match day, so any game's Generate rebuilds that
    // day's round-up for every promotable game (tasks/SPEC-rugby-match-posts.md).
    if (tournament.sport === 'rugby_union') {
      await regenerateMatchDay(tournament, savedFixture, { requireFixture: true });
    } else {
      await generateFixtureContent(tournament, savedFixture, 0, {
        replace: fixture.contentGenerated,
      });
    }

    revalidatePath(`/tournaments/${tournamentId}`);

    return { success: true, ...(started ? { notice: started } : {}) };
  } catch (err) {
    unstable_rethrow(err);
    return stopped(actionFailure(err, 'tournament action saveAndGenerateFixture', 'Could not do that. Please try again.').error);
  }
}

// ---------------------------------------------------------------------------
// bulkGenerateAction
// ---------------------------------------------------------------------------

export async function bulkGenerateAction(
  tournamentId: string,
): Promise<{
  success: boolean;
  error?: string;
  preconditionErrors?: string[];
  generated?: number;
  skipped?: number;
  errors?: Array<{ fixtureId: string; error: string }>;
}> {
  tournamentDebug('action.bulk-generate.start', {
    tournamentId: redactId(tournamentId),
  });

  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');
    tournamentDebug('action.bulk-generate.auth-ok', {
      tournamentId: redactId(tournamentId),
      accountId: redactId(accountId),
    });

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) {
      tournamentDebug('action.bulk-generate.tournament-not-found', {
        tournamentId: redactId(tournamentId),
        accountId: redactId(accountId),
      });
      return { success: false, error: 'Tournament not found' };
    }
    tournamentDebug('action.bulk-generate.tournament-loaded', {
      tournamentId: redactId(tournament.id),
      accountId: redactId(tournament.accountId),
      status: tournament.status,
      platforms: tournament.platforms,
      hasSquareImage: Boolean(tournament.baseImageSquareId),
      hasStoryImage: Boolean(tournament.baseImageStoryId),
    });

    const { ready, missing } = await generationPreconditions(supabase, accountId, tournament);
    tournamentDebug('action.bulk-generate.preconditions-checked', {
      tournamentId: redactId(tournament.id),
      ready,
      missing,
    });

    if (!ready) {
      return { success: false, preconditionErrors: missing, error: missing.join(', ') };
    }

    const fixtures = await getFixturesByTournament(supabase, tournamentId);
    tournamentDebug('action.bulk-generate.fixtures-loaded', {
      tournamentId: redactId(tournament.id),
      fixtureCount: fixtures.length,
      showingCount: fixtures.filter((fixture) => fixture.showing).length,
      confirmedCount: fixtures.filter((fixture) => fixture.teamsConfirmed).length,
      notGeneratedCount: fixtures.filter((fixture) => !fixture.contentGenerated).length,
    });
    const result = await bulkGenerateContent(tournament, fixtures);

    revalidatePath(`/tournaments/${tournamentId}`);
    tournamentDebug('action.bulk-generate.complete', {
      tournamentId: redactId(tournament.id),
      generated: result.generated,
      skipped: result.skipped,
      failed: result.errors.length,
      firstError: result.errors[0]?.error ?? null,
    });

    return {
      success: true,
      generated: result.generated,
      skipped: result.skipped,
      errors: result.errors,
    };
  } catch (err) {
    unstable_rethrow(err);
    tournamentDebugError('action.bulk-generate.unhandled-error', err, {
      tournamentId: redactId(tournamentId),
    });
    return actionFailure(err, 'tournament action bulkGenerateAction', 'Could not do that. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// publishNowFixture
// ---------------------------------------------------------------------------

export async function publishNowFixture(
  tournamentId: string,
  fixtureId: string,
): Promise<{ success: boolean; error?: string; enqueuedCount?: number; notice?: string }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'publish');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const fixture = await getFixtureById(supabase, fixtureId, tournamentId);
    if (!fixture) return { success: false, error: 'Game not found' };

    // Includes the match-day round-up that lists this fixture. Tournaments are
    // Meta only: anything else is left alone.
    const unpublished = (await findContentCoveringFixture(supabase, accountId, fixtureId))
      .filter((item) => !isPublishedContentStatus(item.status) && isMetaPlatform(item.platform ?? 'facebook'));
    if (!unpublished.length) {
      return { success: false, error: 'No unpublished content found for this game' };
    }

    const sendable: typeof unpublished = [];
    for (const item of unpublished) {
      const jobs = await readPublishJobs(supabase, item.id);
      // Sending again before the owner has answered could post it twice.
      if (jobs.some(isUnconfirmedJob)) return { success: false, error: EDIT_REFUSALS.unconfirmed };
      // Sent, left unanswered by the owner (it may be out), or already on its way.
      if (jobs.some((job) => isPublishedJobStatus(job.status) || isLeftUnconfirmedJob(job) || isInFlightStatus(job.status))) continue;
      if (item.status === 'queued' || isInFlightStatus(item.status)) continue;
      sendable.push(item);
    }
    if (!sendable.length) {
      return { success: false, error: 'No publishable content found for this game' };
    }

    // The shared readiness check, on every post first, so half a set never goes out.
    for (const item of sendable) {
      const issues = await getPublishReadinessIssues({
        supabase,
        accountId,
        contentId: item.id,
        platform: item.platform === 'instagram' ? 'instagram' : 'facebook',
        placement: item.placement === 'story' ? 'story' : 'feed',
        alreadyApproved: item.status !== 'draft',
      });
      if (issues.length) {
        return { success: false, error: `Nothing was sent. ${postName(item)}: ${issues.map((issue) => issue.message).join(' ')}` };
      }
    }

    let enqueuedCount = 0;
    const moved: string[] = [];
    for (const item of sendable) {
      const { error: refusal, movedTo } = await sendThroughPlanner(item);
      if (movedTo) moved.push(`${postName(item)} will go at ${movedTo}, the next free time.`);
      if (refusal) {
        revalidatePath(`/tournaments/${tournamentId}`);
        const sent = enqueuedCount ? `${enqueuedCount} sent. ` : 'Nothing was sent. ';
        return { success: false, error: `${sent}${postName(item)}: ${refusal}` };
      }
      enqueuedCount++;
    }

    revalidatePath(`/tournaments/${tournamentId}`);

    return { success: true, enqueuedCount, ...(moved.length ? { notice: moved.join(' ') } : {}) };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action publishNowFixture', 'Could not do that. Please try again.');
  }
}

function postName(item: { platform: string | null; placement: string | null }): string {
  return `${item.platform === 'instagram' ? 'Instagram' : 'Facebook'} ${item.placement === 'story' ? 'story' : 'post'}`;
}

/** Send one post the way the planner does, or say why it did not go. */
async function sendThroughPlanner(item: { id: string; status: string }): Promise<{ error?: string; movedTo?: string }> {
  // The planner may give a feed post a later free time than the one asked for.
  const movedTo = (result: object): { movedTo?: string } => {
    const { scheduledFor, timezone = DEFAULT_TIMEZONE } = result as { scheduledFor?: string; timezone?: string };
    if (!scheduledFor || Date.parse(scheduledFor) - Date.now() <= 2 * 60_000) return {};
    return { movedTo: DateTime.fromISO(scheduledFor).setZone(timezone).toFormat('HH:mm') };
  };
  if (item.status !== 'draft') {
    const result = await publishPlannerContentNow({ contentId: item.id });
    return 'error' in result && result.error ? { error: result.error } : movedTo(result);
  }
  // A draft is moved to the next minute, then approved, as in the planner.
  const due = DateTime.now().setZone(DEFAULT_TIMEZONE).plus({ minutes: 1 }).startOf('minute');
  const moved = await updatePlannerContentSchedule({ contentId: item.id, date: due.toISODate()!, time: due.toFormat('HH:mm') });
  if ('error' in moved && moved.error) return { error: moved.error };
  const approved = await approveDraftContent({ contentId: item.id });
  return 'error' in approved && approved.error ? { error: approved.error } : movedTo(moved);
}

// ---------------------------------------------------------------------------
// toggleFixtureShowing
// ---------------------------------------------------------------------------

export async function toggleFixtureShowing(
  tournamentId: string,
  fixtureId: string,
  showing: boolean,
  options: ChangeOptions = {},
): Promise<TournamentChangeResult> {
  const agreement = answerOf(options);
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const fixture = await getFixtureById(supabase, fixtureId, tournamentId);
    if (!fixture) return { success: false, error: 'Game not found' };

    if (tournament.sport === 'rugby_union') {
      // Hiding a game that was in a round-up rebuilds the day for the games
      // still showing, rather than leaving the whole day's post on hold. A plain
      // save clears contentGenerated but keeps the round-up, so coverage decides.
      const rebuild = !showing && (fixture.contentGenerated
        || (await findContentCoveringFixture(supabase, accountId, fixtureId)).length > 0);
      // Every day the rebuild will clear: this one, and any this game has moved from.
      let replaceFixtureIds: string[] | undefined;
      if (rebuild) {
        const games = await getFixturesByTournament(supabase, tournamentId);
        const leftBehind = await gamesLeftBehind(supabase, accountId, fixture, games);
        const days = new Set([fixture, ...leftBehind].map((game) => matchDayKey(game.kickOffAt)));
        replaceFixtureIds = games
          .filter((other) => other.id !== fixtureId && days.has(matchDayKey(other.kickOffAt)))
          .map((other) => other.id)
          .concat(fixtureId);
      }
      const saved = await saveRugbyFixture(supabase, tournament, fixture, { ...fixture, showing, screeningDecision: showing ? (fixture.screeningDecision === 'confirmed' ? 'confirmed' : 'unconfirmed') : 'not_showing', screeningConfirmedAt: showing ? new Date().toISOString() : fixture.screeningConfirmedAt }, {}, fixture.contentRevision, { ...agreement, replaceFixtureIds });
      if (saved.needsConfirm) return { success: false, needsConfirm: saved.needsConfirm };
      revalidatePath(`/tournaments/${tournamentId}`);
      if (rebuild) {
        const current = await getFixtureById(supabase, fixtureId, tournamentId);
        try {
          if (current) await regenerateMatchDay(tournament, current);
        } catch (err) {
          unstable_rethrow(err);
          return { success: false, error: `Game hidden, but that day's round-up could not be rebuilt: ${actionFailure(err, 'tournament action toggleFixtureShowing', 'something went wrong.').error} Use Generate on another game that day.` };
        }
      }
      if (!saved.posts) return { success: true };
      if (!rebuild) return { success: true, notice: heldNotice(saved.posts, saved.started) };
      const started = await countStillThere(supabase, accountId, saved.postIds);
      return {
        success: true,
        notice: [
          saved.posts > started ? `${countPosts(saved.posts - started)} removed. New ones were made for any other games showing on the days affected.` : '',
          startedSentence(started),
        ].filter(Boolean).join(' '),
      };
    }

    const result = await applyFixtureSave(
      supabase, tournament, fixture, { showing, updated_at: new Date().toISOString() }, {}, agreement,
    );
    if (result.success) revalidatePath(`/tournaments/${tournamentId}`);
    return result;
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action toggleFixtureShowing', 'Could not change that game. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// deleteTournament
// ---------------------------------------------------------------------------

export async function deleteTournament(
  tournamentId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const fixtures = await getFixturesByTournament(supabase, tournamentId);
    const refused = await withGenerationClaim(supabase, fixtures.map((fixture) => fixture.id), async () => {
      // Every fixture is checked: a cleared flag can still leave posts behind.
      // Sent posts stay. Then any picture an earlier, cut off run left behind.
      await deleteUnsentContentForFixtures(supabase, fixtures.map((fixture) => fixture.id), accountId);
      if (!(await removeLeftoverPictures(supabase, accountId, tournamentId))) {
        return { success: false as const, error: PICTURES_LEFT };
      }

      const { error } = await supabase
        .from('tournaments')
        .delete()
        .eq('id', tournamentId)
        .eq('account_id', accountId);

      if (error) return actionFailure(error, 'tournament action deleteTournament', 'Could not delete the tournament. Please try again.');
      return null;
    }, CHANGE_BUSY);
    if (refused) return refused;

    revalidatePath('/tournaments');

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action deleteTournament', 'Could not delete the tournament. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// getFixturePreview
// ---------------------------------------------------------------------------

export interface PreviewItem {
  platform: string;
  placement: string;
  status: string;
  scheduledFor: string | null;
  imageUrl: string;
  captionText: string | null;
}

export async function getFixturePreview(
  tournamentId: string,
  fixtureId: string,
): Promise<{ success: boolean; items?: PreviewItem[]; error?: string }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    // Includes the match-day round-up that lists this fixture.
    const contentItems = await findContentCoveringFixture(supabase, accountId, fixtureId);
    if (!contentItems.length) return { success: true, items: [] };

    const itemIds = contentItems.map((i) => i.id as string);
    const variants = await mustRead(
      supabase
        .from('content_variants')
        .select('content_item_id, body, media_ids')
        .in('content_item_id', itemIds),
      'the post wording',
    );

    const allMediaIds = new Set<string>();
    const itemMediaMap = new Map<string, string[]>();
    const itemCaptionMap = new Map<string, string>();
    for (const v of variants ?? []) {
      const ids = (v as Record<string, unknown>).media_ids as string[] | null;
      const contentItemId = (v as Record<string, unknown>).content_item_id as string;
      const body = (v as Record<string, unknown>).body as string | null;
      if (body) {
        itemCaptionMap.set(contentItemId, body);
      }
      if (ids?.length) {
        itemMediaMap.set(contentItemId, ids);
        ids.forEach((id) => allMediaIds.add(id));
      }
    }

    const urlMap = new Map<string, string>();
    if (allMediaIds.size) {
      const assets = await mustRead(
        supabase
          .from('media_assets')
          .select('id, storage_path')
          .eq('account_id', accountId)
          .in('id', [...allMediaIds]),
        'the post pictures',
      );

      const paths = (assets ?? []).map((a) => (a as Record<string, unknown>).storage_path as string);
      if (paths.length) {
        const signed = await mustRead(
          supabase.storage.from(MEDIA_BUCKET).createSignedUrls(paths, 3600),
          'the post pictures',
        );

        if (signed) {
          for (let i = 0; i < (assets ?? []).length; i++) {
            const asset = assets![i];
            const signedEntry = signed.find((s) => s.path === (asset as Record<string, unknown>).storage_path);
            if (signedEntry?.signedUrl && !signedEntry.error) {
              urlMap.set((asset as Record<string, unknown>).id as string, signedEntry.signedUrl);
            }
          }
        }
      }
    }

    // Rugby posts are stale when any game they cover changed since generation.
    const coveredIds = tournament.sport === 'rugby_union'
      ? [...new Set(contentItems.flatMap((item) => coveredFixtureIds(item.prompt_context)))]
      : [];
    const coveredFixtures = (await Promise.all(coveredIds.map((id) => getFixtureById(supabase, id, tournamentId))))
      .filter((fixture): fixture is TournamentFixture => Boolean(fixture));
    const currentScreenings = coveredFixtures.length ? await projectTournamentFixtures(supabase, tournament, coveredFixtures) : [];
    const fixtureById = new Map(coveredFixtures.map((fixture) => [fixture.id, fixture]));
    const screeningById = new Map(currentScreenings.map((screened) => [screened.id, screened]));
    const isStale = (context: Record<string, unknown> | null): boolean => {
      if (tournament.sport !== 'rugby_union') return false;
      return coveredFixtureIds(context).some((id) => {
        const fixture = fixtureById.get(id);
        const screened = screeningById.get(id);
        return !fixture
          || !postMatchesFixture(context, id, fixtureRow(fixture))
          || (screened?.hours.state !== 'unknown' && context?.screening_hours_fingerprint !== screened?.hours.fingerprint);
      });
    };
    const items: PreviewItem[] = contentItems.map((item) => {
      const mediaIds = itemMediaMap.get(item.id as string) ?? [];
      const imageUrl = mediaIds.length ? (urlMap.get(mediaIds[0]) ?? '') : '';

      return {
        platform: item.platform as string,
        placement: item.placement as string,
        status: isStale(item.prompt_context) ? `${item.status}: screening changed, review required` : item.status as string,
        scheduledFor: (item.scheduled_for as string) ?? null,
        imageUrl,
        captionText: itemCaptionMap.get(item.id as string) ?? ((item.prompt_context as Record<string, unknown> | null)?.screening_caption as string | undefined) ?? null,
      };
    });

    return { success: true, items };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action getFixturePreview', 'Could not load the preview. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// importFixtures
// ---------------------------------------------------------------------------

export interface ImportError {
  row: number;
  error: string;
}

export interface ImportRow {
  /** The line of the file, so an error can name it. */
  rowNumber?: number;
  importKey?: string | null;
  teamsConfirmed?: boolean;
  roundNumber?: number | null;
  finalPosition?: number | null;
  plannedEndAt?: string | null;
  sourceUrl?: string | null;
  sourceCheckedAt?: string | null;
  matchNumber: number;
  round: string;
  /** Left out when the file has no such column, so the saved value is kept. */
  groupName?: string | null;
  teamA: string;
  teamB: string;
  kickOffAt: string;
  venueCity?: string | null;
  showing?: boolean;
}

export interface ImportResult {
  success: boolean;
  imported: number;
  skipped: number;
  errors: ImportError[];
  needsConfirm?: Confirmation;
  notice?: string;
}

/** The columns a football row writes. A column the file does not have is not written. */
function footballImportColumns(row: ImportRow, existing?: TournamentFixture): Record<string, unknown> {
  const parsed = fixtureCreateSchema.parse(row);
  // The file's answer, else the saved one while the teams are the same.
  const sameTeams = existing && existing.teamA === parsed.teamA && existing.teamB === parsed.teamB;
  const confirmed = parsed.teamsConfirmed ?? (sameTeams ? existing.teamsConfirmed : true);
  return {
    match_number: parsed.matchNumber,
    round: parsed.round,
    team_a: parsed.teamA,
    team_b: parsed.teamB,
    teams_confirmed: confirmed && areBothTeamsConfirmed(parsed.teamA, parsed.teamB),
    kick_off_at: parsed.kickOffAt,
    ...(row.groupName !== undefined ? { group_name: parsed.groupName ?? null } : {}),
    ...(row.venueCity !== undefined ? { venue_city: parsed.venueCity ?? null } : {}),
    ...(row.showing !== undefined ? { showing: parsed.showing } : {}),
  };
}

export async function importFixtures(
  tournamentId: string,
  fixtures: ImportRow[],
  options: ChangeOptions = {},
): Promise<ImportResult> {
  const agreement = answerOf(options);
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    await assertEntitled({ supabase, accountId }, 'create');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, imported: 0, skipped: 0, errors: [{ row: 0, error: 'Tournament not found' }] };

    if (fixtures.length > 500) {
      return { success: false, imported: 0, skipped: 0, errors: [{ row: 0, error: 'Maximum 500 games per import' }] };
    }

    const rugby = tournament.sport === 'rugby_union';
    let saved = await getFixturesByTournament(supabase, tournamentId);
    const match = (row: ImportRow): TournamentFixture | undefined => saved.find((fixture) =>
      rugby ? Boolean(row.importKey) && fixture.importKey === row.importKey : fixture.matchNumber === row.matchNumber);
    const changes = (row: ImportRow, existing: TournamentFixture): boolean => {
      const before = fixtureRow(existing);
      try {
        if (!rugby) return footballFacts(before) !== footballFacts({ ...before, ...footballImportColumns(row, existing) });
        const parsed = fixtureCreateSchema.parse(row);
        // A rugby import puts each game back to awaiting a screening decision.
        return existing.showing
          || parsed.teamA !== existing.teamA
          || parsed.teamB !== existing.teamB
          || Date.parse(parsed.kickOffAt) !== Date.parse(existing.kickOffAt);
      } catch {
        return false; // The row is refused below, with its reason.
      }
    };

    // A football import replaces posts, so none may be made for a game it names while it runs.
    const claimIds = rugby ? [] : fixtures.flatMap((row) => match(row)?.id ?? []);
    return await withGenerationClaim(supabase, claimIds, async (): Promise<ImportResult> => {
    // Read again now the claim is held, and only then decide what changed.
    saved = await getFixturesByTournament(supabase, tournamentId);
    const changed = new Set(fixtures.flatMap((row) => {
      const existing = match(row);
      return existing && changes(row, existing) ? [existing.id] : [];
    }));
    const found: Affected = changed.size ? await affectedPosts(supabase, accountId, [...changed]) : { live: [], binned: [] };
    // A rugby post in the Trash is only held: the sender checks it again.
    const affected = rugby ? { live: found.live, binned: [] } : found;
    if (idsOf(affected).length && !isAgreed(idsOf(affected), agreement)) {
      return { success: false, imported: 0, skipped: 0, errors: [], needsConfirm: confirmationFor(affected, rugby ? 'hold' : 'remove') };
    }
    const covering = (posts: Affected['live'], fixtureId: string) =>
      posts.filter((post) => coveredFixtureIds(post.prompt_context).includes(fixtureId));

    let imported = 0;
    const removed = nothingRemoved();
    const skipped = 0;
    const errors: ImportError[] = [];

    for (let i = 0; i < fixtures.length; i++) {
      const row = fixtures[i];
      const rowNumber = row.rowNumber ?? i + 1;
      const rowRemoved = nothingRemoved();
      try {
        const parsed = fixtureCreateSchema.parse(row);
        const existing = match(row);
        if (rugby) {
          if (!parsed.importKey) throw new OwnerError('Rugby imports require a stable import_key.');
          let result: { success: boolean; error?: string };
          if (existing) {
            const update = fixtureUpdateSchema.parse({ ...existing, ...parsed, teamsConfirmed: (parsed.teamsConfirmed ?? existing.teamsConfirmed) === true, showing: false, screeningDecision: 'unconfirmed', contentRevision: existing.contentRevision });
            // Already asked about, above, for the whole file.
            result = await applyFixtureSave(supabase, tournament, existing, fixtureUpdates(update), update, { replacing: true });
          } else {
            result = await createFixture(tournamentId, { ...parsed, showing: false, screeningDecision: 'unconfirmed' });
          }
          if (!result.success) throw new OwnerError(result.error ?? 'This row could not be saved.');
          imported++;
          continue;
        }

        const columns = footballImportColumns(row, existing);
        if (existing && changed.has(existing.id)) {
          await removeAffected(supabase, accountId, {
            live: covering(affected.live, existing.id),
            binned: covering(affected.binned, existing.id),
          }, rowRemoved);
          if (rowRemoved.live || rowRemoved.binned) columns.content_generated = false;
        }
        const { error: upsertError } = await supabase
          .from('tournament_fixtures')
          .upsert({ tournament_id: tournamentId, ...columns }, { onConflict: 'tournament_id,match_number' });

        if (upsertError) {
          errors.push({ row: rowNumber, error: `${actionFailure(upsertError, 'tournament action importFixtures', 'This row could not be saved.').error}${alsoRemoved(rowRemoved)}` });
        } else {
          imported++;
        }
      } catch (err) {
        unstable_rethrow(err);
        errors.push({ row: rowNumber, error: `${actionFailure(err, 'tournament action importFixtures', 'This row could not be saved.').error}${alsoRemoved(rowRemoved)}` });
      } finally {
        removed.live += rowRemoved.live;
        removed.binned += rowRemoved.binned;
        removed.started += rowRemoved.started;
      }
    }

    revalidatePath(`/tournaments/${tournamentId}`);

    return { success: true, imported, skipped, errors, ...(removedSummary(removed) ? { notice: removedNotice(removed) } : {}) };
    }, CHANGE_BUSY);
  } catch (err) {
    unstable_rethrow(err);
    return { success: false, imported: 0, skipped: 0, errors: [{ row: 0, error: actionFailure(err, 'tournament action importFixtures', 'Could not import the games. Please try again.').error }] };
  }
}

// ---------------------------------------------------------------------------
// regenerateFeedApiKey
// ---------------------------------------------------------------------------

export async function regenerateFeedApiKey(
  tournamentId: string,
): Promise<{ success: true; apiKey: string } | { success: false; error: string }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const crypto = await import('node:crypto');
    const apiKey = crypto.randomBytes(16).toString('hex');

    const db = createServiceSupabaseClient();
    const { error } = await db
      .from('tournaments')
      .update({ feed_api_key: apiKey, updated_at: new Date().toISOString() })
      .eq('id', tournamentId)
      .eq('account_id', accountId);

    if (error) return actionFailure(error, 'tournament action regenerateFeedApiKey', 'Could not create the feed key. Please try again.');

    revalidatePath(`/tournaments/${tournamentId}`);
    return { success: true, apiKey };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action regenerateFeedApiKey', 'Could not create the feed key. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// disableFeedApiKey
// ---------------------------------------------------------------------------

export async function disableFeedApiKey(
  tournamentId: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');

    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };

    const db = createServiceSupabaseClient();
    const { error } = await db
      .from('tournaments')
      .update({ feed_api_key: null, updated_at: new Date().toISOString() })
      .eq('id', tournamentId)
      .eq('account_id', accountId);

    if (error) return actionFailure(error, 'tournament action disableFeedApiKey', 'Could not turn off the feed key. Please try again.');

    revalidatePath(`/tournaments/${tournamentId}`);
    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return actionFailure(err, 'tournament action disableFeedApiKey', 'Could not turn off the feed key. Please try again.');
  }
}

export async function getFixtureScreeningPreview(tournamentId: string, input: unknown): Promise<{ success: boolean; error?: string; screening?: import('@/lib/tournament/screening').ScreeningProjection }> {
  try {
    const { supabase, accountId } = await requireFeatureContext('tournaments');
    const tournament = await getTournamentById(supabase, tournamentId, accountId);
    if (!tournament) return { success: false, error: 'Tournament not found' };
    const parsed = fixtureCreateSchema.parse(input);
    const [result] = await projectTournamentFixtures(supabase, tournament, [{ ...parsed, id: '', tournamentId, teamsConfirmed: parsed.teamsConfirmed ?? false, bookingUrl: parsed.bookingUrl || null } as TournamentFixture]);
    return { success: true, screening: result.screening };
  } catch (error) {
    unstable_rethrow(error);
    return actionFailure(error, 'tournament action getFixtureScreeningPreview', 'Could not load the preview. Please try again.');
  }
}
