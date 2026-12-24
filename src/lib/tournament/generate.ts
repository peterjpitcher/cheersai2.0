import { OwnerError, ownerMessage } from '@/lib/errors/owner-message';
import { NATIONS_TEMPLATE_VERSION, nationsContentLinks } from '../../../supabase/functions/_shared/nations-content-contract';
import { projectTournamentFixtures, type ScreenedFixture } from './screening-service';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';
import pLimit from 'p-limit';

import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { discardUnsentJobs } from '@/lib/publishing/discard-unsent';
import { enqueueAndDispatch } from '@/lib/publishing/queue';
import { getPublishReadinessIssues } from '@/lib/publishing/preflight';
import { applyChannelRules } from '@/lib/ai/content-rules';
import { compositeOverlay } from '@/lib/tournament/overlay';
import { displayTeamName } from '@/lib/tournament/team-display';
import { interpolatePostTemplate } from '@/lib/tournament/template';
import { buildRugbyMatchCopy, buildRugbyMenuLine, buildRugbyRoundupCopy, joinRugbyParagraphs } from '@/lib/tournament/rugby-copy';
import { findContentCoveringFixture } from '@/lib/tournament/content-freshness';
import { printedHost, requireTournamentBrand, type TournamentBrand } from '@/lib/tournament/brand';
import { withGenerationClaim } from '@/lib/tournament/claim';
import { fixtureRow, footballFacts } from '@/lib/tournament/facts';
import { rugbyFixtureFacts } from '../../../supabase/functions/_shared/tournament-facts';
import { coveredFixtureIds } from '../../../supabase/functions/_shared/tournament-roundup';
import { getFixtureById, getFixturesByTournament, getPublishedPlacements, getTournamentById } from '@/lib/tournament/queries';
import { isInFlightStatus, isPublishedContentStatus } from '@/lib/tournament/published-status';
import { postIdsWithSentJobs } from '@/lib/content/sent-posts';
import { findAssetUses } from '@/lib/library/asset-use';
import { formatEventDateLong } from '@/lib/utils/date';
import { DEFAULT_TIMEZONE, MEDIA_BUCKET } from '@/lib/constants';
import { redactId, tournamentDebug, tournamentDebugError } from '@/lib/tournament/debug';
import type { Tournament, TournamentFixture, TournamentPlatform, ContentPlacement } from '@/types/tournament';
import type { OverlayData } from '@/lib/tournament/overlay';

// ---------------------------------------------------------------------------
// Pure helpers (exported for testing)
// ---------------------------------------------------------------------------

const STAGGER_MS = 5 * 60 * 1000; // 5 minutes between posts sharing a kick-off time

/** Returns the stagger offset in milliseconds for a given index within a kick-off group. */
export function computeStaggerOffset(index: number): number {
  return index * STAGGER_MS;
}

/**
 * Computes the scheduled-for timestamp: kick-off minus the lead, plus stagger.
 *
 * A whole-day lead (24, 48, 72, 168 hours; the UI calls these "N days before")
 * means the same London clock time N calendar days earlier, so a lead that
 * crosses a clock change keeps the kick-off's clock time instead of drifting
 * an hour. Any other lead is elapsed hours. The stagger is elapsed time.
 * Only kick-offs between 01:00 and 02:00 hit an odd post-day time: in the
 * spring gap Luxon moves the post an hour later; in the repeated autumn hour
 * it keeps the kick-off's own offset.
 */
export function computeScheduledFor(
  kickOff: Date,
  leadHours: number,
  staggerIndex: number,
): Date {
  const lead = leadHours % 24 === 0 ? { days: leadHours / 24 } : { hours: leadHours };
  const base = DateTime.fromJSDate(kickOff, { zone: DEFAULT_TIMEZONE }).minus(lead);
  return new Date(base.toMillis() + computeStaggerOffset(staggerIndex));
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const ROUND_LABELS: Record<string, string> = {
  group_stage: 'Group',
  round_of_32: 'Round of 32',
  round_of_16: 'Round of 16',
  quarter_final: 'Quarter-Final',
  semi_final: 'Semi-Final',
  third_place: 'Third Place Play-Off',
  final: 'Final',
  league_round: 'League round',
  placement_final: 'Placement final',
};

export function formatRoundLabel(round: string, groupName: string | null): string {
  if (round === 'group_stage' && groupName) {
    const name = groupName.replace(/^\s*group\s+/i, '').trim();
    return `Group ${name}`;
  }
  return ROUND_LABELS[round] ?? round;
}

interface TournamentContentPayload {
  body: string;
  promptContext: Record<string, unknown>;
}

function buildTournamentFeedBody({
  templateBody,
  fixture,
  brandName,
}: {
  templateBody: string;
  fixture: Pick<TournamentFixture, 'teamA' | 'teamB'>;
  brandName: string;
}): string {
  const base = templateBody.trim();
  const fallback = `${fixture.teamA} vs ${fixture.teamB}`;

  return [
    base || fallback,
    `Settle in at ${brandName} for the build-up, the match, and a proper pub atmosphere.`,
    'Book a table if you want a spot sorted, or come along and enjoy it with us on the night.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Instagram word limit for a round-up: its fixture list and notes are never cut. */
const ROUNDUP_CAPTION_WORD_LIMIT = 200;

/** Whether a screening has verified kitchen service to promote. */
function hasVerifiedFood(screened: ScreenedFixture): boolean {
  const food = screened.screening.foodPromotion;
  const windows = food.kind === 'during_screening' ? food.overlapWindows : food.kind === 'before_match' ? food.serviceWindows : [];
  return screened.hours.kitchenState === 'known' && windows.some(window => Date.parse(window.endAt) > Date.parse(window.startAt));
}

export function buildTournamentContentPayload({
  tournament,
  fixture,
  platform,
  placement,
  scheduledFor,
  screened,
  roundup,
  brand,
}: {
  brand: Pick<TournamentBrand, 'name' | 'bookingUrl'>;
  tournament: Pick<Tournament, 'id' | 'houseRulesText' | 'postTemplate'> & Partial<Pick<Tournament, 'updatedAt'>>;
  screened?: ScreenedFixture;
  fixture: Pick<TournamentFixture, 'id' | 'teamA' | 'teamB' | 'kickOffAt' | 'round' | 'groupName' | 'bookingUrl'>;
  platform: TournamentPlatform;
  placement: ContentPlacement;
  scheduledFor: Date;
  /** Every screened game that day, lead first. Two or more make the post a match-day round-up. */
  roundup?: ScreenedFixture[];
}): TournamentContentPayload {
  const kickOff = new Date(fixture.kickOffAt);
  const kickOffDt = DateTime.fromJSDate(kickOff, { zone: 'Europe/London' });
  const games = screened && roundup && roundup.length > 1 ? roundup : null;
  const title = games ? `Rugby on ${formatEventDateLong(kickOffDt)}` : `${fixture.teamA} vs ${fixture.teamB}`;

  // The game's own booking link wins over the brand's.
  const bookingUrl = fixture.bookingUrl || brand.bookingUrl;
  const templateVars = {
    team_a: fixture.teamA,
    team_b: fixture.teamB,
    date: kickOffDt.toFormat('EEEE d MMMM'),
    time: kickOffDt.toFormat('h:mm a'),
    group_round: formatRoundLabel(fixture.round, fixture.groupName),
    house_rules: tournament.houseRulesText ?? '',
    // Left empty for football: the booking line is added from the post's link,
    // and a link inside a sentence would take the sentence with it on Instagram.
    booking_url: '',
  };

  const promptContext: Record<string, unknown> = {
    tournament_fixture_id: fixture.id,
    tournament_id: tournament.id,
    source: 'tournament',
    useCase: 'event',
    eventStart: kickOff.toISOString(),
    placement,
    title,
    ctaUrl: bookingUrl,
    linkInBioUrl: bookingUrl,
    ctaLabel: 'Book a table',
  };

  if (screened) {
    promptContext.screening_revision = screened.contentRevision;
    promptContext.screening_hours_fingerprint = screened.hours.fingerprint;
    promptContext.tournament_updated_at = tournament.updatedAt;
    promptContext.screening_sport = 'rugby_union';
    promptContext.screening_template_version = NATIONS_TEMPLATE_VERSION;
    Object.assign(promptContext, nationsContentLinks(fixture.id, kickOffDt.toISODate()!, fixture.bookingUrl));
    templateVars.booking_url = String(promptContext.booking_url);
    if (games) {
      // The lead keeps tournament_fixture_id; every game the post covers, and
      // the revision it was written from, is recorded for the safety checks.
      promptContext.roundup_fixture_ids = games.map(game => game.id);
      promptContext.roundup_revisions = Object.fromEntries(games.map(game => [game.id, game.contentRevision]));
      promptContext.caption_word_limit = ROUNDUP_CAPTION_WORD_LIMIT;
    }
  }
  const templateBody = interpolatePostTemplate(tournament.postTemplate, templateVars);
  const hasFoodService = screened ? (games ?? [screened]).some(hasVerifiedFood) : false;
  const menuUrl = hasFoodService
    ? kickOffDt.weekday === 7
      ? 'https://www.the-anchor.pub/sunday-roast'
      : 'https://www.the-anchor.pub/food-menu'
    : null;
  if (menuUrl) promptContext.screening_menu_url = menuUrl;
  const rugbyCopy = games
    ? buildRugbyRoundupCopy(games.map(game => ({ fixture: game, screened: game })))
    : screened ? buildRugbyMatchCopy({ fixture, screened }) : null;
  const rawBody = rugbyCopy
    ? joinRugbyParagraphs(rugbyCopy.lines)
    : placement === 'feed'
    ? buildTournamentFeedBody({ templateBody, fixture, brandName: brand.name })
    : templateBody;
  if (rugbyCopy) promptContext.screening_caption = rawBody;
  const { body: processedBody } = applyChannelRules({
    body: rawBody,
    platform,
    placement,
    context: promptContext,
    scheduledFor,
  });

  const body = rugbyCopy
    ? finishRugbyBody(processedBody, {
      menuLine: platform === 'facebook' && placement === 'feed' ? buildRugbyMenuLine(fixture.kickOffAt, menuUrl) : null,
      ctaUrl: String(promptContext.ctaUrl),
    })
    : processedBody;

  if (rugbyCopy && placement === 'feed' && rugbyCopy.requiredLines.some(line => !body.includes(line))) {
    throw new OwnerError('Screening opening or kitchen details were shortened. Review the generated copy before publishing.');
  }
  return { body, promptContext };
}

/**
 * Channel rules return one paragraph per line with the booking line last. Rugby
 * copy reads better with a blank line between paragraphs (a round-up's fixture
 * list stays a tight list), and the verified menu link (Facebook only,
 * tasks/SPEC-nations-sunday-menu.md) goes just above the booking line, so the
 * post carries one booking link and at most one menu link.
 */
function finishRugbyBody(processedBody: string, { menuLine, ctaUrl }: { menuLine: string | null; ctaUrl: string }): string {
  const lines = processedBody.split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return '';
  if (menuLine) {
    const ctaIndex = lines.findIndex(line => line.includes(ctaUrl));
    lines.splice(ctaIndex >= 0 ? ctaIndex : lines.length, 0, menuLine);
  }
  return joinRugbyParagraphs(lines);
}

export function buildTournamentOverlayData({
  tournament,
  fixture,
  roundup,
  brand,
}: {
  brand: Pick<TournamentBrand, 'bookingUrl' | 'accentColour' | 'footerNote'>;
  tournament: Pick<Tournament, 'name' | 'houseRulesText'>;
  fixture: Pick<TournamentFixture, 'teamA' | 'teamB' | 'kickOffAt' | 'round' | 'groupName'> & { bookingUrl?: string | null };
  /** Every game in a match-day round-up, in kick-off order. */
  roundup?: Array<Pick<TournamentFixture, 'teamA' | 'teamB' | 'kickOffAt'>>;
}): OverlayData {
  const kickOff = new Date(fixture.kickOffAt);
  const kickOffDt = DateTime.fromJSDate(kickOff, { zone: 'Europe/London' });

  return {
    tournamentName: tournament.name,
    teamA: displayTeamName(fixture.teamA),
    teamB: displayTeamName(fixture.teamB),
    dateDisplay: kickOffDt.toFormat('EEEE d MMMM'),
    timeDisplay: kickOffDt.toFormat('h:mm a'),
    roundLabel: formatRoundLabel(fixture.round, fixture.groupName),
    houseRulesText: tournament.houseRulesText,
    bookingUrl: printedHost(fixture.bookingUrl || brand.bookingUrl),
    accentColour: brand.accentColour,
    footerNote: brand.footerNote ?? '',
    ...(roundup && roundup.length > 1
      ? {
        matches: roundup.map(game => ({
          timeDisplay: DateTime.fromISO(game.kickOffAt, { zone: 'Europe/London' }).toFormat('h:mm a'),
          teamA: displayTeamName(game.teamA),
          teamB: displayTeamName(game.teamB),
        })),
      }
      : {}),
  };
}

interface PlacementSpec {
  platform: TournamentPlatform;
  placement: ContentPlacement;
  dimensions: { width: number; height: number };
  baseImageId: string;
  aspectClass: 'square' | 'story';
}

function buildPlacementSpecs(
  tournament: Tournament,
): PlacementSpec[] {
  const specs: PlacementSpec[] = [];

  for (const platform of tournament.platforms) {
    // Feed (square)
    if (tournament.baseImageSquareId) {
      specs.push({
        platform,
        placement: 'feed',
        dimensions: { width: 1080, height: 1080 },
        baseImageId: tournament.baseImageSquareId,
        aspectClass: 'square',
      });
    }

    // Story (9:16)
    if (tournament.baseImageStoryId) {
      specs.push({
        platform,
        placement: 'story',
        dimensions: { width: 1080, height: 1920 },
        baseImageId: tournament.baseImageStoryId,
        aspectClass: 'story',
      });
    }
  }

  return specs;
}

async function downloadBaseImage(
  supabase: SupabaseClient,
  accountId: string,
  mediaAssetId: string,
): Promise<Buffer> {
  tournamentDebug('generate.base-image.download.start', {
    mediaAssetId: redactId(mediaAssetId),
  });

  // Look up the storage path from media_assets
  const { data: asset, error: assetError } = await supabase
    .from('media_assets')
    .select('storage_path')
    .eq('id', mediaAssetId)
    .eq('account_id', accountId)
    .single();

  if (assetError || !asset) {
    tournamentDebugError('generate.base-image.lookup-failed', assetError ?? new Error('missing asset'), {
      mediaAssetId: redactId(mediaAssetId),
    });
    throw new Error(`Base image asset not found: ${mediaAssetId}`);
  }

  const { data: blob, error: downloadError } = await supabase.storage
    .from(MEDIA_BUCKET)
    .download(asset.storage_path);

  if (downloadError || !blob) {
    tournamentDebugError('generate.base-image.download-failed', downloadError ?? new Error('missing blob'), {
      mediaAssetId: redactId(mediaAssetId),
      storagePath: asset.storage_path,
    });
    throw new Error(`Failed to download base image: ${downloadError?.message ?? 'unknown'}`);
  }

  const arrayBuffer = await blob.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  tournamentDebug('generate.base-image.download.success', {
    mediaAssetId: redactId(mediaAssetId),
    storagePath: asset.storage_path,
    bytes: buffer.byteLength,
  });
  return buffer;
}

// ---------------------------------------------------------------------------
// Main generation function
// ---------------------------------------------------------------------------

interface GenerateFixtureContentOptions {
  /** Replace the posts of a game already marked as generated. */
  replace?: boolean;
  /** The caller already holds the claim for the games covered. */
  claimed?: boolean;
  /** The games that claim covers. */
  claimedIds?: string[];
  /** Pre-downloaded base images keyed by media asset ID , avoids redundant downloads. */
  baseImageCache?: Map<string, Buffer>;
}

/** A fixture's match day: its kick-off date in London. */
export function matchDayKey(kickOffAt: string): string {
  return DateTime.fromISO(kickOffAt, { zone: 'Europe/London' }).toISODate() ?? kickOffAt.slice(0, 10);
}

/** Kick-off order, then match number, so a day's lead game is stable. */
export function compareKickOff(
  first: Pick<TournamentFixture, 'kickOffAt' | 'matchNumber'>,
  second: Pick<TournamentFixture, 'kickOffAt' | 'matchNumber'>,
): number {
  return Date.parse(first.kickOffAt) - Date.parse(second.kickOffAt) || first.matchNumber - second.matchNumber;
}

/** Fixtures grouped by London match day, days in date order, games in kick-off order. */
export function groupByMatchDay<T extends Pick<TournamentFixture, 'kickOffAt' | 'matchNumber'>>(fixtures: T[]): Array<[string, T[]]> {
  const days = new Map<string, T[]>();
  for (const fixture of fixtures) {
    const day = matchDayKey(fixture.kickOffAt);
    days.set(day, [...(days.get(day) ?? []), fixture]);
  }
  return [...days.entries()]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([day, games]) => [day, [...games].sort(compareKickOff)]);
}

interface MatchDayGame {
  fixture: TournamentFixture;
  screened: ScreenedFixture;
}

/**
 * The games on a fixture's match day that can be promoted (showing, teams
 * confirmed, screening eligible), in kick-off order then match number. The
 * first one leads the day's round-up (tasks/SPEC-rugby-match-posts.md part 2).
 */
async function resolveMatchDay(
  supabase: SupabaseClient,
  tournament: Tournament,
  fixture: TournamentFixture,
): Promise<MatchDayGame[]> {
  const day = matchDayKey(fixture.kickOffAt);
  const candidates = (await getFixturesByTournament(supabase, tournament.id))
    .filter(other => other.id !== fixture.id && matchDayKey(other.kickOffAt) === day);
  // The caller's copy of the fixture wins, as it may have just been saved.
  candidates.push(fixture);
  const promotable = candidates.filter(game => game.showing && game.teamsConfirmed);
  if (!promotable.length) return [];
  const projected = await projectTournamentFixtures(supabase, tournament, promotable);
  return promotable
    .map((game, index) => ({ fixture: game, screened: projected[index] }))
    .filter(({ screened }) => screened.screening.canGenerateTeamPromotion)
    .sort((first, second) => compareKickOff(first.fixture, second.fixture));
}

/** A game or tournament changed under a run that was making its posts. */
const CHANGED_WHILE_CREATING = 'The game changed while its posts were being created, so nothing was kept. Generate again.';
const NO_LONGER_GENERATABLE = 'This game can no longer be posted about. Check that the tournament is active and the game is showing with its teams confirmed.';

/** The tournament and game as saved now. */
async function readNow(
  supabase: SupabaseClient,
  tournament: Tournament,
  fixtureId: string,
): Promise<{ tournament: Tournament; fixture: TournamentFixture }> {
  const [current, fixture] = await Promise.all([
    getTournamentById(supabase, tournament.id, tournament.accountId),
    getFixtureById(supabase, fixtureId, tournament.id),
  ]);
  if (!current || current.status !== 'active' || !fixture) throw new OwnerError(NO_LONGER_GENERATABLE);
  return { tournament: current, fixture };
}

export async function generateFixtureContent(
  requestedTournament: Tournament,
  requestedFixture: TournamentFixture,
  staggerIndex = 0,
  options: GenerateFixtureContentOptions = {},
): Promise<void> {
  const supabase = createServiceSupabaseClient();
  if (!options.claimed) {
    const games = requestedTournament.sport === 'rugby_union'
      ? (await resolveMatchDay(supabase, requestedTournament, requestedFixture)).map(game => game.fixture.id)
      : [];
    const claimedIds = [...new Set([requestedFixture.id, ...games])];
    return withGenerationClaim(supabase, claimedIds, () => generateFixtureContent(
      requestedTournament, requestedFixture, staggerIndex, { ...options, claimed: true, claimedIds },
    ));
  }

  // Only what is saved now is used: a change may have landed since the caller read.
  const now = await readNow(supabase, requestedTournament, requestedFixture.id);
  const tournament = now.tournament;
  let fixture = now.fixture;
  let screened: ScreenedFixture | undefined;
  let dayGames: MatchDayGame[] = [];
  if (tournament.sport === 'rugby_union') {
    // Rugby posts once per match day: the day's first game leads a round-up of
    // every promotable game that day, and the others carry no posts of their own.
    dayGames = await resolveMatchDay(supabase, tournament, fixture);
    if (!dayGames.some(game => game.fixture.id === requestedFixture.id)) throw new OwnerError('Confirm teams, broadcast and screening within existing hours before generating.');
    if (options.claimedIds && dayGames.some(game => !options.claimedIds!.includes(game.fixture.id))) throw new OwnerError(CHANGED_WHILE_CREATING);
    fixture = dayGames[0].fixture;
    screened = dayGames[0].screened;
  } else if (!fixture.showing || !fixture.teamsConfirmed) {
    throw new OwnerError(NO_LONGER_GENERATABLE);
  }
  const roundup = dayGames.length > 1 ? dayGames.map(game => game.screened) : undefined;
  const coveredIds = dayGames.length ? dayGames.map(game => game.fixture.id) : [fixture.id];
  // Read before anything changes: no brand booking link means no posts.
  const brand = await requireTournamentBrand(supabase, tournament.accountId, tournament.sport);
  const fixtureDebug = {
    tournamentId: redactId(tournament.id),
    fixtureId: redactId(fixture.id),
    matchNumber: fixture.matchNumber,
    teamA: fixture.teamA,
    teamB: fixture.teamB,
  };

  tournamentDebug('generate.fixture.start', {
    ...fixtureDebug,
    staggerIndex,
    replace: options.replace === true,
  });

  await createFixturePosts({
    supabase, tournament, fixture, screened, dayGames, roundup, coveredIds, brand, staggerIndex, options, fixtureDebug,
  });
}

/**
 * Stop, so the run is rolled back, if the tournament or a game it used has
 * changed since it was read. Covers a change made without the claim.
 */
async function assertUnchanged(
  supabase: SupabaseClient,
  tournament: Tournament,
  games: TournamentFixture[],
): Promise<void> {
  const facts = tournament.sport === 'rugby_union' ? rugbyFixtureFacts : footballFacts;
  for (const game of games) {
    const { fixture } = await readNow(supabase, tournament, game.id);
    if (facts(fixtureRow(fixture)) !== facts(fixtureRow(game))) throw new OwnerError(CHANGED_WHILE_CREATING);
  }
}

/** The work of one claimed run. */
async function createFixturePosts({
  supabase, tournament, fixture, screened, dayGames, roundup, coveredIds, brand, staggerIndex, options, fixtureDebug,
}: {
  supabase: SupabaseClient;
  tournament: Tournament;
  fixture: TournamentFixture;
  screened: ScreenedFixture | undefined;
  dayGames: MatchDayGame[];
  roundup: ScreenedFixture[] | undefined;
  coveredIds: string[];
  brand: TournamentBrand;
  staggerIndex: number;
  options: GenerateFixtureContentOptions;
  fixtureDebug: Record<string, unknown>;
}): Promise<void> {
  // An earlier run may have finished while this one waited to start.
  if (!options.replace && fixture.contentGenerated) {
    tournamentDebug('generate.fixture.already-generated', fixtureDebug);
    return;
  }

  // Unsent posts left from before are replaced, never added to. A rugby day is
  // cleared by regenerateMatchDay, for every game on it.
  if (tournament.sport !== 'rugby_union') {
    await deleteFixtureContentItems(supabase, fixture.id, tournament.accountId, true);
  }

  // Track created resources for rollback on failure
  const createdStoragePaths: string[] = [];
  const createdMediaAssetIds: string[] = [];
  const createdContentItemIds: string[] = [];

  try {
    // Determine which placements to generate
    const allSpecs = buildPlacementSpecs(tournament);
    let specs = allSpecs;

    tournamentDebug('generate.fixture.specs-built', {
      ...fixtureDebug,
      allSpecs: allSpecs.map((spec) => ({
        platform: spec.platform,
        placement: spec.placement,
        dimensions: spec.dimensions,
        baseImageId: redactId(spec.baseImageId),
      })),
    });

    {
      // A placement already published for any game it covers is not posted again.
      const published = new Set<string>();
      for (const id of coveredIds) {
        for (const placement of await getPublishedPlacements(supabase, id, tournament.accountId)) published.add(placement);
      }
      specs = allSpecs.filter(
        (s) => !published.has(`${s.platform}:${s.placement}`),
      );
      tournamentDebug('generate.fixture.skip-published-filtered', {
        ...fixtureDebug,
        publishedPlacements: [...published],
        remainingSpecCount: specs.length,
      });
    }

    if (!specs.length) {
      // Nothing to generate , mark as done
      await supabase
        .from('tournament_fixtures')
        .update({ content_generated: true })
        .in('id', coveredIds);
      tournamentDebug('generate.fixture.no-specs-marked-generated', fixtureDebug);
      return;
    }

    // Prepare overlay data
    const kickOff = new Date(fixture.kickOffAt);
    const overlayData = buildTournamentOverlayData({ tournament, fixture, brand, roundup: dayGames.map(game => game.fixture) });
    if (screened) {
      const { imageNote } = roundup
        ? buildRugbyRoundupCopy(roundup.map(game => ({ fixture: game, screened: game })))
        : buildRugbyMatchCopy({ fixture, screened });
      overlayData.houseRulesText = imageNote;
      overlayData.bookingLabel = roundup ? 'Book your table at' : 'Book a table for this game';
      overlayData.footerNote = imageNote;
    }

    // Download base images (use cache if provided, otherwise fetch and de-duplicate)
    const uniqueBaseIds = [...new Set(specs.map((s) => s.baseImageId))];
    const baseImageBuffers = new Map<string, Buffer>();
    for (const baseId of uniqueBaseIds) {
      const cached = options.baseImageCache?.get(baseId);
      if (cached) {
        baseImageBuffers.set(baseId, cached);
      } else {
        baseImageBuffers.set(baseId, await downloadBaseImage(supabase, tournament.accountId, baseId));
      }
    }
    tournamentDebug('generate.fixture.base-images-ready', {
      ...fixtureDebug,
      baseImageIds: uniqueBaseIds.map(redactId),
      fromCache: options.baseImageCache ? uniqueBaseIds.filter((id) => options.baseImageCache!.has(id)).length : 0,
    });

    // Process each placement
    for (const spec of specs) {
      const baseBuffer = baseImageBuffers.get(spec.baseImageId)!;
      const placementDebug = {
        ...fixtureDebug,
        platform: spec.platform,
        placement: spec.placement,
        dimensions: spec.dimensions,
        baseImageId: redactId(spec.baseImageId),
      };

      // Render overlay composite
      tournamentDebug('generate.fixture.render-placement.start', placementDebug);
      const composited = await compositeOverlay(baseBuffer, overlayData, spec.dimensions);
      tournamentDebug('generate.fixture.render-placement.success', {
        ...placementDebug,
        outputBytes: composited.byteLength,
      });

      // A rugby day has one post per placement, so it never needs staggering.
      const scheduledFor = computeScheduledFor(kickOff, tournament.postLeadHours, dayGames.length ? 0 : staggerIndex);
      const isPastDue = scheduledFor.getTime() < Date.now();
      const { body, promptContext } = buildTournamentContentPayload({
        screened,
        tournament,
        fixture,
        platform: spec.platform,
        placement: spec.placement,
        scheduledFor,
        roundup,
        brand,
      });
      if (screened) {
        // What each game looked like when this was written: the post is held if it changes.
        promptContext.fixture_facts = Object.fromEntries(
          dayGames.map(game => [game.fixture.id, rugbyFixtureFacts(fixtureRow(game.fixture))]),
        );
      }

      // Upload to storage
      // A path of its own each time: a sent post, perhaps in Trash, keeps the file it was made with.
      const storagePath = `tournaments/${tournament.id}/${fixture.id}/${spec.platform}-${spec.placement}-${crypto.randomUUID()}.jpg`;
      const { error: uploadError } = await supabase.storage
        .from(MEDIA_BUCKET)
        .upload(storagePath, composited, {
          contentType: 'image/jpeg',
          upsert: true,
        });

      if (uploadError) {
        tournamentDebugError('generate.fixture.storage-upload-failed', uploadError, {
          ...placementDebug,
          storagePath,
        });
        throw new Error(`Storage upload failed: ${uploadError.message}`);
      }
      createdStoragePaths.push(storagePath);
      tournamentDebug('generate.fixture.storage-uploaded', {
        ...placementDebug,
        storagePath,
      });

      // Create media_asset
      const { data: mediaAsset, error: mediaError } = await supabase
        .from('media_assets')
        .insert({
          account_id: tournament.accountId,
          storage_path: storagePath,
          file_name: roundup
            ? `rugby-${matchDayKey(fixture.kickOffAt)}-${roundup.length}-games-${spec.placement}.jpg`
            : `${fixture.teamA}-vs-${fixture.teamB}-${spec.placement}.jpg`,
          media_type: 'image',
          mime_type: 'image/jpeg',
          size_bytes: composited.byteLength,
          tags: ['Tournament'],
          processed_status: 'ready',
          processed_at: new Date().toISOString(),
          aspect_class: spec.aspectClass,
          derived_variants: spec.aspectClass === 'story'
            ? { story: storagePath }
            : {},
        })
        .select('id')
        .single();

      if (mediaError || !mediaAsset) {
        tournamentDebugError('generate.fixture.media-asset-failed', mediaError ?? new Error('missing media asset'), placementDebug);
        throw new Error(`Media asset creation failed: ${mediaError?.message ?? 'unknown'}`);
      }
      createdMediaAssetIds.push(mediaAsset.id);
      tournamentDebug('generate.fixture.media-asset-created', {
        ...placementDebug,
        mediaAssetId: redactId(mediaAsset.id),
      });

      // Create content_item
      const { data: contentItem, error: contentError } = await supabase
        .from('content_items')
        .insert({
          account_id: tournament.accountId,
          platform: spec.platform,
          placement: spec.placement,
          scheduled_for: scheduledFor.toISOString(),
          scheduled_at: scheduledFor.toISOString(),
          status: 'draft',
          auto_generated: true,
          prompt_context: promptContext,
        })
        .select('id')
        .single();

      if (contentError || !contentItem) {
        tournamentDebugError('generate.fixture.content-item-failed', contentError ?? new Error('missing content item'), placementDebug);
        throw new Error(`Content item creation failed: ${contentError?.message ?? 'unknown'}`);
      }
      createdContentItemIds.push(contentItem.id);
      tournamentDebug('generate.fixture.content-item-created', {
        ...placementDebug,
        contentItemId: redactId(contentItem.id),
        scheduledFor: scheduledFor.toISOString(),
        status: 'draft',
      });

      // Create content_variant
      const { data: variant, error: variantError } = await supabase
        .from('content_variants')
        .insert({
          content_item_id: contentItem.id,
          body,
          media_ids: [mediaAsset.id],
        })
        .select('id')
        .single();

      if (variantError || !variant) {
        tournamentDebugError('generate.fixture.content-variant-failed', variantError ?? new Error('missing content variant'), {
          ...placementDebug,
          contentItemId: redactId(contentItem.id),
        });
        throw new Error(`Content variant creation failed: ${variantError?.message ?? 'unknown'}`);
      }
      tournamentDebug('generate.fixture.content-variant-created', {
        ...placementDebug,
        contentItemId: redactId(contentItem.id),
        variantId: redactId(variant.id),
      });

      // Run preflight check
      const issues = await getPublishReadinessIssues({
        supabase,
        accountId: tournament.accountId,
        contentId: contentItem.id,
        platform: spec.platform,
        placement: spec.placement,
      });

      // Enqueue if preflight passes and not past due
      if (!issues.length && !isPastDue) {
        // The post becomes "scheduled" before its job exists: the publish
        // worker refuses a job whose post is still a draft
        // (CONTENT_NOT_PUBLISHABLE), and a fixture that is already due could
        // otherwise be picked up in between and never retried. If the enqueue then fails, the worker recreates missing
        // jobs for scheduled posts on its next run.
        const scheduledNowIso = new Date().toISOString();
        const { error: statusError } = await supabase
          .from('content_items')
          .update({ status: 'scheduled', updated_at: scheduledNowIso })
          .eq('id', contentItem.id);
        if (statusError) {
          tournamentDebugError('generate.fixture.content-status-update-failed', statusError, {
            ...placementDebug,
            contentItemId: redactId(contentItem.id),
          });
          throw statusError;
        }
        await enqueueAndDispatch({
          contentItemId: contentItem.id,
          accountId: tournament.accountId,
          platform: spec.platform,
          scheduledAt: scheduledFor,
          placement: spec.placement,
          variantId: variant.id,
        });
        tournamentDebug('generate.fixture.publish-job-enqueued', {
          ...placementDebug,
          contentItemId: redactId(contentItem.id),
          variantId: redactId(variant.id),
          scheduledFor: scheduledFor.toISOString(),
        });
      } else {
        if (issues.length) {
          const blockedNowIso = new Date().toISOString();
          const { error: blockedStatusError } = await supabase
            .from('content_items')
            .update({
              status: 'failed',
              updated_at: blockedNowIso,
              prompt_context: {
                ...promptContext,
                readinessIssues: issues,
              },
            })
            .eq('id', contentItem.id);

          if (blockedStatusError) {
            tournamentDebugError('generate.fixture.content-status-update-failed', blockedStatusError, {
              ...placementDebug,
              contentItemId: redactId(contentItem.id),
            });
            throw blockedStatusError;
          }
        }
        tournamentDebug('generate.fixture.publish-job-skipped', {
          ...placementDebug,
          contentItemId: redactId(contentItem.id),
          isPastDue,
          readinessIssueCount: issues.length,
          readinessIssues: issues,
        });
      }
    }

    await assertUnchanged(supabase, tournament, dayGames.length ? dayGames.map(game => game.fixture) : [fixture]);

    // Mark the fixture, and every other game a round-up covers, as generated
    await supabase
      .from('tournament_fixtures')
      .update({ content_generated: true })
      .in('id', coveredIds);
    tournamentDebug('generate.fixture.success', fixtureDebug);
  } catch (error) {
    // Rollback: clean up any resources created during this attempt
    tournamentDebugError('generate.fixture.failed-rolling-back', error, {
      ...fixtureDebug,
      createdStoragePathCount: createdStoragePaths.length,
      createdMediaAssetCount: createdMediaAssetIds.length,
      createdContentItemCount: createdContentItemIds.length,
    });
    await cleanupFailedGeneration(supabase, tournament.accountId, createdStoragePaths, createdMediaAssetIds, createdContentItemIds);
    tournamentDebug('generate.fixture.rollback-complete', fixtureDebug);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Rollback helper
// ---------------------------------------------------------------------------

/** Exported for its test. */
export async function cleanupFailedGeneration(
  supabase: SupabaseClient,
  accountId: string,
  storagePaths: string[],
  mediaAssetIds: string[],
  contentItemIds: string[],
): Promise<void> {
  tournamentDebug('generate.cleanup.start', {
    storagePathCount: storagePaths.length,
    mediaAssetCount: mediaAssetIds.length,
    contentItemCount: contentItemIds.length,
  });

  // Delete content items first (cascades to variants and jobs). A post the
  // sender has already taken or sent is kept.
  if (contentItemIds.length) {
    try {
      const { discard, kept } = await discardUnsentJobs(supabase, accountId, contentItemIds);
      await supabase
        .from('content_items')
        .delete()
        .in('id', discard);
      // A kept post still needs its pictures and files.
      if (kept.length) return;
    } catch (error) {
      tournamentDebugError('generate.cleanup.posts-kept', error, { contentItemCount: contentItemIds.length });
      return;
    }
  }

  // Delete media assets
  if (mediaAssetIds.length) {
    await supabase
      .from('media_assets')
      .delete()
      .eq('account_id', accountId)
      .in('id', mediaAssetIds);
  }

  // Remove uploaded storage objects
  if (storagePaths.length) {
    await supabase.storage
      .from(MEDIA_BUCKET)
      .remove(storagePaths);
  }

  tournamentDebug('generate.cleanup.success', {
    storagePathCount: storagePaths.length,
    mediaAssetCount: mediaAssetIds.length,
    contentItemCount: contentItemIds.length,
  });
}

// ---------------------------------------------------------------------------
// Bulk generation
// ---------------------------------------------------------------------------

const BULK_CONCURRENCY = 3;
/** Shown for a post that failed for a reason not written for owners. The log keeps the detail. */
const POST_FAILED_MESSAGE = 'This post could not be created. Please try again.';

export async function bulkGenerateContent(
  tournament: Tournament,
  fixtures: TournamentFixture[],
): Promise<{ generated: number; skipped: number; errors: Array<{ fixtureId: string; error: string }> }> {
  // Filter eligible fixtures: showing, teams confirmed, not yet generated
  const eligible = fixtures.filter(
    (f) => f.showing && f.teamsConfirmed && !f.contentGenerated,
  );
  tournamentDebug('bulk.generate.start', {
    tournamentId: redactId(tournament.id),
    totalFixtures: fixtures.length,
    eligibleFixtures: eligible.length,
    showingFixtures: fixtures.filter((fixture) => fixture.showing).length,
    confirmedFixtures: fixtures.filter((fixture) => fixture.teamsConfirmed).length,
    alreadyGeneratedFixtures: fixtures.filter((fixture) => fixture.contentGenerated).length,
  });

  if (!eligible.length) {
    tournamentDebug('bulk.generate.complete', {
      tournamentId: redactId(tournament.id),
      generated: 0,
      skipped: fixtures.length,
      failed: 0,
      firstError: null,
    });
    return { generated: 0, skipped: fixtures.length, errors: [] };
  }

  // Pre-download base images once for the entire bulk run
  const supabase = createServiceSupabaseClient();
  // Refuse before anything is deleted or made.
  await requireTournamentBrand(supabase, tournament.accountId, tournament.sport);
  const baseImageIds = new Set<string>();
  if (tournament.baseImageSquareId) baseImageIds.add(tournament.baseImageSquareId);
  if (tournament.baseImageStoryId) baseImageIds.add(tournament.baseImageStoryId);

  const baseImageCache = new Map<string, Buffer>();
  tournamentDebug('bulk.generate.downloading-base-images', {
    tournamentId: redactId(tournament.id),
    imageCount: baseImageIds.size,
  });
  for (const imageId of baseImageIds) {
    baseImageCache.set(imageId, await downloadBaseImage(supabase, tournament.accountId, imageId));
  }
  tournamentDebug('bulk.generate.base-images-cached', {
    tournamentId: redactId(tournament.id),
    imageCount: baseImageCache.size,
    totalBytes: [...baseImageCache.values()].reduce((sum, buf) => sum + buf.byteLength, 0),
  });

  if (tournament.sport === 'rugby_union') {
    return bulkGenerateMatchDays(tournament, fixtures, eligible, baseImageCache);
  }

  // Group by kick-off time, then sort within each group by match_number for
  // deterministic stagger ordering
  const byKickOff = new Map<string, TournamentFixture[]>();
  for (const f of eligible) {
    const key = f.kickOffAt;
    if (!byKickOff.has(key)) byKickOff.set(key, []);
    byKickOff.get(key)!.push(f);
  }

  // Sort groups by kick-off time (ascending)
  const sortedGroups = [...byKickOff.entries()].sort(
    ([a], [b]) => new Date(a).getTime() - new Date(b).getTime(),
  );
  tournamentDebug('bulk.generate.groups-ready', {
    tournamentId: redactId(tournament.id),
    groupCount: sortedGroups.length,
    groups: sortedGroups.map(([kickOffAt, group]) => ({
      kickOffAt,
      fixtureCount: group.length,
      matchNumbers: group.map((fixture) => fixture.matchNumber),
    })),
  });

  // Flatten into ordered tasks with stagger indices
  const tasks: Array<{ fixture: TournamentFixture; staggerIndex: number }> = [];
  for (const [, group] of sortedGroups) {
    group.sort((a, b) => a.matchNumber - b.matchNumber);
    for (let i = 0; i < group.length; i++) {
      tasks.push({ fixture: group[i], staggerIndex: i });
    }
  }

  // Process fixtures concurrently with controlled parallelism
  const limit = pLimit(BULK_CONCURRENCY);
  let generated = 0;
  const skipped = fixtures.length - eligible.length;
  const errors: Array<{ fixtureId: string; error: string }> = [];

  const results = await Promise.allSettled(
    tasks.map(({ fixture, staggerIndex }) =>
      limit(async () => {
        await generateFixtureContent(tournament, fixture, staggerIndex, {
          baseImageCache,
        });
        return fixture.id;
      }),
    ),
  );

  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.status === 'fulfilled') {
      generated++;
    } else {
      const fixture = tasks[i].fixture;
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
      tournamentDebugError('bulk.generate.fixture-failed', result.reason, {
        tournamentId: redactId(tournament.id),
        fixtureId: redactId(fixture.id),
        matchNumber: fixture.matchNumber,
        teamA: fixture.teamA,
        teamB: fixture.teamB,
        message,
      });
      errors.push({ fixtureId: fixture.id, error: ownerMessage(result.reason, POST_FAILED_MESSAGE) });
    }
  }

  tournamentDebug('bulk.generate.complete', {
    tournamentId: redactId(tournament.id),
    generated,
    skipped,
    failed: errors.length,
    firstError: errors[0]?.error ?? null,
  });

  return { generated, skipped, errors };
}

/**
 * Rugby bulk generation: each match day with a game that has no posts yet is
 * rebuilt as one round-up, so a newly confirmed game joins its day's post.
 */
async function bulkGenerateMatchDays(
  tournament: Tournament,
  fixtures: TournamentFixture[],
  eligible: TournamentFixture[],
  baseImageCache: Map<string, Buffer>,
): Promise<{ generated: number; skipped: number; errors: Array<{ fixtureId: string; error: string }> }> {
  const ordered = groupByMatchDay(eligible);
  // A game moved to another day still sits in its old day's round-up. That
  // round-up is deleted here, once, before the days are rebuilt side by side,
  // and its day is added to the run. Each day is rebuilt exactly once.
  const supabase = createServiceSupabaseClient();
  const days = new Set(ordered.map(([day]) => day));
  for (const lead of await clearStaleRoundups(supabase, tournament, fixtures)) {
    const day = matchDayKey(lead.kickOffAt);
    if (!days.has(day)) {
      days.add(day);
      ordered.push([day, [lead]]);
    }
  }
  const limit = pLimit(BULK_CONCURRENCY);
  const results = await Promise.allSettled(ordered.map(([, dayFixtures]) => limit(() =>
    regenerateMatchDay(tournament, dayFixtures[0], { baseImageCache, rebuildDaysLeftBehind: false }))));

  let generated = 0;
  const errors: Array<{ fixtureId: string; error: string }> = [];
  const eligibleIds = new Set(eligible.map((fixture) => fixture.id));
  results.forEach((result, index) => {
    const dayFixtures = ordered[index][1].filter((fixture) => eligibleIds.has(fixture.id));
    if (result.status === 'fulfilled') {
      // Count what the round-up covers; a game the screening rules exclude
      // gets no post and is reported, not counted.
      const covered = new Set(result.value);
      for (const fixture of dayFixtures) {
        if (covered.has(fixture.id)) generated += 1;
        else errors.push({ fixtureId: fixture.id, error: NOT_PROMOTABLE_MESSAGE });
      }
      return;
    }
    const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
    const shown = ownerMessage(result.reason, POST_FAILED_MESSAGE);
    tournamentDebugError('bulk.generate.match-day-failed', result.reason, {
      tournamentId: redactId(tournament.id),
      day: ordered[index][0],
      message,
    });
    for (const fixture of dayFixtures) errors.push({ fixtureId: fixture.id, error: shown });
  });

  tournamentDebug('bulk.generate.complete', {
    tournamentId: redactId(tournament.id),
    generated,
    skipped: fixtures.length - eligible.length,
    failed: errors.length,
    firstError: errors[0]?.error ?? null,
  });
  return { generated, skipped: fixtures.length - eligible.length, errors };
}

const NOT_PROMOTABLE_MESSAGE = 'Confirm teams, broadcast and screening within existing hours before generating.';

/**
 * One game from each other match day whose unpublished round-up still lists
 * this game, because the game has since moved day. Rebuilding this game's day
 * deletes that round-up, so those days must be rebuilt as well.
 */
export async function gamesLeftBehind(
  supabase: SupabaseClient,
  accountId: string,
  fixture: TournamentFixture,
  fixtures: TournamentFixture[],
): Promise<TournamentFixture[]> {
  const day = matchDayKey(fixture.kickOffAt);
  const byId = new Map(fixtures.map((other) => [other.id, other]));
  const leads = new Map<string, TournamentFixture>();
  for (const item of await findContentCoveringFixture(supabase, accountId, fixture.id)) {
    if (isPublishedContentStatus(item.status)) continue;
    // The day the round-up was written for, from its own lead kick-off. Where
    // its other games sit now says nothing: they may have moved too.
    const eventStart = item.prompt_context?.eventStart;
    if (typeof eventStart !== 'string') continue;
    const departedDay = matchDayKey(eventStart);
    if (departedDay === day || leads.has(departedDay)) continue;
    // A game still on that day leads its rebuild; with none left, there is nothing to rebuild.
    const lead = coveredFixtureIds(item.prompt_context)
      .map((id) => byId.get(id))
      .find((other) => other && other.id !== fixture.id && matchDayKey(other.kickOffAt) === departedDay);
    if (lead) leads.set(departedDay, lead);
  }
  return [...leads.values()];
}

/**
 * Before Generate All rebuilds days side by side: delete every unsent round-up
 * of this tournament that lists a game no longer on the day it was written for
 * (its eventStart), once and up front, and return a game from each such day
 * that still has one, so that day is rebuilt too. A stale round-up is deleted
 * even when none of its games is left on its day; otherwise the rebuilds of
 * its games' new days would each find and delete it at the same time, and one
 * could remove what another had just made.
 */
export async function clearStaleRoundups(
  supabase: SupabaseClient,
  tournament: Tournament,
  fixtures: TournamentFixture[],
): Promise<TournamentFixture[]> {
  const { data, error } = await supabase
    .from('content_items')
    .select('id, status, prompt_context')
    .eq('account_id', tournament.accountId)
    .is('deleted_at', null)
    .contains('prompt_context', { source: 'tournament', tournament_id: tournament.id });
  if (error) throw error;

  const byId = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const stale: StoredContent[] = [];
  const leads = new Map<string, TournamentFixture>();
  for (const item of (data ?? []) as StoredContent[]) {
    const eventStart = item.prompt_context?.eventStart;
    if (typeof eventStart !== 'string') continue;
    const day = matchDayKey(eventStart);
    const covered = coveredFixtureIds(item.prompt_context)
      .map((id) => byId.get(id))
      .filter((fixture): fixture is TournamentFixture => Boolean(fixture));
    if (!covered.some((fixture) => matchDayKey(fixture.kickOffAt) !== day)) continue;
    stale.push(item);
    const lead = covered.find((fixture) => matchDayKey(fixture.kickOffAt) === day);
    if (lead && !leads.has(day)) leads.set(day, lead);
  }
  const unsent = await unsentOnly(supabase, tournament.accountId, stale);
  await removeContentItems(supabase, tournament.accountId, unsent);
  // Only days whose round-up was actually deleted need rebuilding.
  const deletedDays = new Set(unsent.map((item) => matchDayKey(item.prompt_context?.eventStart as string)));
  return [...leads.entries()].filter(([day]) => deletedDays.has(day)).map(([, lead]) => lead);
}

/**
 * Rebuild a rugby match day's round-up from scratch: delete the day's
 * unpublished posts, then generate one round-up for every promotable game that
 * day. Placements already published are not posted again. With requireFixture,
 * the given game must itself be promotable, checked before anything is deleted.
 * When the game has moved from another day, that day's round-up (which still
 * lists it) is deleted here, so that day is rebuilt too unless the caller
 * rebuilds it itself (rebuildDaysLeftBehind: false, as Generate All does).
 * Returns the ids of the games the new round-up covers (none when no game is
 * promotable).
 */
export async function regenerateMatchDay(
  tournament: Tournament,
  fixture: TournamentFixture,
  { requireFixture = false, baseImageCache, rebuildDaysLeftBehind = true }: {
    requireFixture?: boolean;
    baseImageCache?: Map<string, Buffer>;
    rebuildDaysLeftBehind?: boolean;
  } = {},
): Promise<string[]> {
  const supabase = createServiceSupabaseClient();
  // Refuse before anything is deleted.
  await requireTournamentBrand(supabase, tournament.accountId, tournament.sport);
  const day = matchDayKey(fixture.kickOffAt);
  const fixtures = await getFixturesByTournament(supabase, tournament.id);
  const leftBehind = rebuildDaysLeftBehind ? await gamesLeftBehind(supabase, tournament.accountId, fixture, fixtures) : [];
  const dayIds = fixtures
    .filter(other => matchDayKey(other.kickOffAt) === day)
    .map(other => other.id);
  const claimIds = [...new Set([...dayIds, fixture.id])];
  let games: MatchDayGame[] = [];
  await withGenerationClaim(supabase, claimIds, async () => {
    // Read once the claim is held, so the day is the day as saved now.
    const current = (await getFixtureById(supabase, fixture.id, tournament.id)) ?? fixture;
    games = await resolveMatchDay(supabase, tournament, current);
    if (requireFixture && !games.some(game => game.fixture.id === fixture.id)) {
      throw new OwnerError(NOT_PROMOTABLE_MESSAGE);
    }
    for (const id of claimIds) {
      await deleteFixtureContentItems(supabase, id, tournament.accountId, true);
    }
    const { error: resetError } = await supabase
      .from('tournament_fixtures')
      .update({ content_generated: false })
      .eq('tournament_id', tournament.id)
      .in('id', claimIds);
    if (resetError) throw resetError;

    if (games.length) {
      await generateFixtureContent(tournament, games[0].fixture, 0, { claimed: true, claimedIds: claimIds, baseImageCache });
    }
  });
  for (const lead of leftBehind) {
    await regenerateMatchDay(tournament, lead, { baseImageCache, rebuildDaysLeftBehind: false });
  }
  return games.map(game => game.fixture.id);
}

// ---------------------------------------------------------------------------
// Content deletion / cleanup
// ---------------------------------------------------------------------------

interface StoredContent {
  id: string;
  status: string;
  prompt_context: Record<string, unknown> | null;
}

/**
 * The posts that are safe to delete: not marked sent or being sent, and with no
 * send record saying they went out or may have (sent-posts.ts, the same rule
 * that stops the Trash purging them). A failed lookup throws.
 */
async function unsentOnly<T extends StoredContent>(supabase: SupabaseClient, accountId: string, items: T[]): Promise<T[]> {
  if (!items.length) return items;
  const sent = await postIdsWithSentJobs(supabase, items.map((item) => item.id), accountId);
  return items.filter((item) => !sent.has(item.id) && !isPublishedContentStatus(item.status) && !isInFlightStatus(item.status));
}

/** A picture row as the clean-up needs it. */
interface PictureRow {
  id: string;
  storage_path: string;
}

/** Ids and games handled per request, or side by side. */
const DELETE_CHUNK = 100;
const PARALLEL = 10;
/** File paths are long, so a request holds fewer of them than ids. */
const PATH_CHUNK = 20;

function inChunks<T>(items: T[], size = DELETE_CHUNK): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, at) => items.slice(at * size, (at + 1) * size));
}

/** The generator writes under the tournament's own folder; the uploaded base pictures are not its work. */
function isGenerated(path: string | null | undefined, tournamentId: string): boolean {
  const folder = `tournaments/${tournamentId}/`;
  return Boolean(path?.startsWith(folder) && !path.startsWith(`${folder}base/`));
}

/**
 * Remove those of these generated pictures that nothing uses, a chunk at a
 * time so a run cut off leaves whole rows for the next one to find. A failure
 * leaves pictures behind, is logged and answers false.
 */
async function removePictures(supabase: SupabaseClient, accountId: string, pictures: PictureRow[]): Promise<boolean> {
  if (!pictures.length) return true;
  try {
    const uses = await findAssetUses(supabase, accountId, pictures.map((picture) => picture.id));
    for (const chunk of inChunks(pictures.filter((picture) => uses.get(picture.id)?.state === 'unused'), PATH_CHUNK)) {
      const { data: removed, error: deleteError } = await supabase
        .from('media_assets')
        .delete()
        .eq('account_id', accountId)
        .in('id', chunk.map((picture) => picture.id))
        .select('id');
      if (deleteError) throw deleteError;
      const gone = new Set(((removed ?? []) as Array<{ id: string }>).map((row) => row.id));
      const paths = [...new Set(chunk.filter((picture) => gone.has(picture.id)).map((picture) => picture.storage_path))];
      if (!paths.length) continue;

      // Older pictures shared one path per game, so another may still use it.
      const { data: sharing, error: sharingError } = await supabase
        .from('media_assets')
        .select('storage_path')
        .eq('account_id', accountId)
        .in('storage_path', paths);
      if (sharingError) throw sharingError;
      const shared = new Set(((sharing ?? []) as Array<{ storage_path: string }>).map((row) => row.storage_path));
      const unshared = paths.filter((path) => !shared.has(path));
      if (!unshared.length) continue;

      const { error: storageError } = await supabase.storage.from(MEDIA_BUCKET).remove(unshared);
      if (storageError) throw storageError;
    }
    return true;
  } catch (error) {
    tournamentDebugError('delete.media-kept', error, { mediaAssetCount: pictures.length });
    return false;
  }
}

/**
 * Remove the pictures made for deleted posts, never one from the library, even
 * one swapped in by hand.
 */
async function removeGeneratedMedia(
  supabase: SupabaseClient,
  accountId: string,
  mediaTournaments: ReadonlyMap<string, string>,
): Promise<void> {
  const pictures: PictureRow[] = [];
  for (const ids of inChunks([...mediaTournaments.keys()])) {
    const { data, error } = await supabase
      .from('media_assets')
      .select('id, storage_path')
      .eq('account_id', accountId)
      .in('id', ids);
    if (error) {
      tournamentDebugError('delete.media-kept', error, { mediaAssetCount: ids.length });
      continue;
    }
    pictures.push(...((data ?? []) as PictureRow[]).filter((row) => isGenerated(row.storage_path, mediaTournaments.get(row.id)!)));
  }
  await removePictures(supabase, accountId, pictures);
}

/**
 * Pick up generated pictures no post uses, such as those left by a delete that
 * was cut off after its posts had gone. Only for deleting a game or a
 * tournament: a generation under way makes its picture before its post.
 * False means some may be left, so the game or tournament should stay.
 */
export async function removeLeftoverPictures(
  supabase: SupabaseClient,
  accountId: string,
  tournamentId: string,
  fixtureId?: string,
): Promise<boolean> {
  const folder = fixtureId ? `tournaments/${tournamentId}/${fixtureId}/` : `tournaments/${tournamentId}/`;
  const pictures: PictureRow[] = [];
  try {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('media_assets')
        .select('id, storage_path')
        .eq('account_id', accountId)
        .like('storage_path', `${folder}%`)
        .order('id', { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      const page = (data ?? []) as PictureRow[];
      pictures.push(...page.filter((row) => isGenerated(row.storage_path, tournamentId)));
      if (page.length < 1000) break;
    }
  } catch (error) {
    tournamentDebugError('delete.media-kept', error, { mediaAssetCount: pictures.length });
    return false;
  }
  return removePictures(supabase, accountId, pictures);
}

/**
 * Delete these posts and the pictures made for them, then clear the generated
 * flag of every game they covered that no longer has a post. A post sent or
 * being sent is kept. `resetFixtureId` is always cleared, covered or not.
 */
async function removeContentItems(
  supabase: SupabaseClient,
  accountId: string,
  items: StoredContent[],
  { fixtureId, resetFixtureId }: { fixtureId?: string; resetFixtureId?: string } = {},
): Promise<number> {
  if (!items.length) return 0;

  const byId = new Map(items.map((item) => [item.id, item]));
  const deletedItems: StoredContent[] = [];
  const mediaTournaments = new Map<string, string>();

  for (const chunk of inChunks([...byId.keys()])) {
    // Jobs nothing has taken go first, so the sender cannot take one now.
    const { discard } = await discardUnsentJobs(supabase, accountId, chunk);
    if (!discard.length) continue;

    // Read before the delete, which takes the variants with it.
    const { data: variants, error: variantError } = await supabase
      .from('content_variants')
      .select('content_item_id, media_ids')
      .in('content_item_id', discard);
    if (variantError) throw variantError;

    const { data: deletedRows, error: deleteError } = await supabase
      .from('content_items')
      .delete()
      .eq('account_id', accountId)
      .not('status', 'in', '(posted,publishing,published)')
      .in('id', discard)
      .select('id');
    if (deleteError) throw deleteError;
    const deleted = new Set(((deletedRows ?? []) as Array<{ id: string }>).map((row) => row.id));
    for (const id of deleted) deletedItems.push(byId.get(id)!);

    for (const variant of (variants ?? []) as Array<{ content_item_id: string; media_ids: string[] | null }>) {
      if (!deleted.has(variant.content_item_id)) continue;
      const tournamentId = byId.get(variant.content_item_id)?.prompt_context?.tournament_id;
      if (typeof tournamentId !== 'string') continue;
      for (const mediaId of variant.media_ids ?? []) mediaTournaments.set(mediaId, tournamentId);
    }
  }
  await removeGeneratedMedia(supabase, accountId, mediaTournaments);

  // A deleted round-up also leaves the other games it listed without a post, so
  // every fixture it covered is re-checked, not only the one asked for.
  const affectedFixtureIds = new Set<string>(fixtureId ? [fixtureId] : []);
  for (const item of deletedItems) {
    for (const id of coveredFixtureIds(item.prompt_context)) affectedFixtureIds.add(id);
  }
  for (const group of inChunks([...affectedFixtureIds], PARALLEL)) {
    await Promise.all(group.map(async (id) => {
      const keepsPosts = id === resetFixtureId
        ? false
        : (await findContentCoveringFixture(supabase, accountId, id)).length > 0;
      if (!keepsPosts) {
        await supabase
          .from('tournament_fixtures')
          .update({ content_generated: false })
          .eq('id', id);
      }
    }));
  }

  return deletedItems.length;
}

/** Every unsent post of these games, deleted in one pass, for a whole tournament. */
export async function deleteUnsentContentForFixtures(
  supabase: SupabaseClient,
  fixtureIds: string[],
  accountId: string,
): Promise<number> {
  const found = new Map<string, StoredContent>();
  for (const group of inChunks(fixtureIds, PARALLEL)) {
    const results = await Promise.all(group.map(
      (id) => findContentCoveringFixture(supabase, accountId, id, { includeDeleted: true }),
    ));
    for (const item of results.flat()) found.set(item.id, item);
  }
  return removeContentItems(supabase, accountId, await unsentOnly(supabase, accountId, [...found.values()]));
}

/**
 * Delete exactly the posts a question listed. A post that has started sending
 * since is kept. Answers how many went.
 */
export async function removeListedPosts(
  supabase: SupabaseClient,
  accountId: string,
  posts: StoredContent[],
): Promise<number> {
  return removeContentItems(supabase, accountId, posts);
}

export async function deleteFixtureContentItems(
  supabase: SupabaseClient,
  fixtureId: string,
  accountId: string,
  onlyUnpublished = false,
): Promise<number> {
  // Includes any match-day round-up that lists this fixture, and binned posts.
  const fixtureItems = await findContentCoveringFixture(supabase, accountId, fixtureId, { includeDeleted: true });
  if (!fixtureItems.length) return 0;

  const itemsToDelete = onlyUnpublished ? await unsentOnly(supabase, accountId, fixtureItems) : fixtureItems;
  return removeContentItems(supabase, accountId, itemsToDelete, {
    fixtureId,
    // Deleting everything for a game always leaves it without posts.
    resetFixtureId: onlyUnpublished ? undefined : fixtureId,
  });
}
