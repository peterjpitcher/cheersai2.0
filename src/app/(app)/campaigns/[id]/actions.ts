'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';

import { requireFeatureContext } from '@/lib/auth/features';
import { requireAuthContext } from '@/lib/auth/server';
import { featureFlags } from '@/env';
import { MEDIA_BUCKET } from '@/lib/constants';
import { computeAdSetSpendCaps } from '@/lib/campaigns/food-budget-weighting';
import { toLondonDateTime, toMidnightLondon, toNextMidnightLondon } from '@/lib/campaigns/time-utils';
import {
  applyInterestTargeting,
  normaliseResolvedInterests,
} from '@/lib/campaigns/interest-targeting';
import {
  createMetaAd,
  createMetaAdCreative,
  createMetaAdSet,
  createMetaCampaign,
  fetchMetaAdSetSchedule,
  MetaApiError,
  pauseMetaObject,
  searchMetaGeoLocations,
  setMetaObjectStatus,
  uploadMetaImage,
  type CreateCampaignParams,
  type MetaAdSetScheduleEntry,
  type MetaGeoLocation,
} from '@/lib/meta/marketing';
import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import {
  DELIVERY_SCHEDULE_TIMEZONE,
  describeDeliverySchedule,
  isDeliverySchedule,
  metaAdSetScheduleMatches,
  normaliseDeliverySchedule,
  toMetaAdSetSchedule,
  validateDeliverySchedule,
} from '@/lib/campaigns/delivery-schedule';
import { splitBudgetPence, splitError } from '@/lib/campaigns/budget-allocation';
import { refusePaidAction } from '@/lib/campaigns/guards';
import { pauseOnMeta } from '@/lib/campaigns/lifecycle';
import { stopOnMeta } from '@/lib/campaigns/meta-state';
import { claimPublish, claimStamps, holdsClaim, releasePublish } from '@/lib/campaigns/publish-lock';
import { spendMatches, type SpendTerms } from '@/lib/campaigns/spend';
import { mustWrite } from '@/lib/campaigns/writes';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { OwnerError, ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { logPublishAuditEvent } from '@/lib/publishing/audit';
import { syncMetaCampaignPerformance } from '@/lib/campaigns/performance-sync';
import { buildConversionReadiness } from '@/lib/campaigns/conversion-readiness';
import {
  buildAdUtmContentKey,
  buildCreativeVariantKey,
  normaliseCreativeFormat,
} from '@/lib/campaigns/ad-attribution';
import { resolveAdLinkUrl } from '@/lib/campaigns/ad-link';
import {
  collectManagementMetaAdVariants,
  ensureManagementMetaAdVariantLinks,
} from '@/lib/campaigns/management-tracking';
import type { AudienceMode, GeoRadiusMiles, ResolvedMetaInterest } from '@/types/campaigns';

// ---------------------------------------------------------------------------
// Local DB row types
// ---------------------------------------------------------------------------

interface CampaignRow {
  id: string;
  account_id: string;
  meta_campaign_id: string | null;
  name: string;
  objective: string;
  special_ad_category: string;
  budget_type: string;
  budget_amount: number;
  geo_radius_miles: number | null;
  audience_mode: string | null;
  resolved_interests: unknown;
  campaign_kind: string | null;
  source_snapshot: Record<string, unknown> | null;
  start_date: string;
  end_date: string | null;
  destination_url: string | null;
  // jsonb, untrusted until validateDeliverySchedule passes; null means no schedule.
  delivery_schedule?: unknown;
  status: string;
  archived_at?: string | null;
  publish_started_at?: string | null;
}

interface AdRow {
  status?: string | null;
  id: string;
  meta_ad_id: string | null;
  meta_creative_id: string | null;
  name: string;
  headline: string;
  primary_text: string;
  description: string;
  cta: string;
  media_asset_id: string | null;
  angle: string | null;
  creative_format: string | null;
  creative_variant_key: string | null;
  utm_content_key: string | null;
}

interface AdSetRow {
  id: string;
  meta_adset_id: string | null;
  name: string;
  targeting: Record<string, unknown>;
  optimisation_goal: string;
  bid_strategy: string;
  budget_amount: number | null;
  phase_start: string | null;
  phase_end: string | null;
  adset_media_asset_id: string | null;
  ads_stop_time?: string | null;
  ads_start_time?: string | null;
  service_key?: string | null;
  decision_stage?: string | null;
  budget_weight?: number | null;
  ads: AdRow[];
}

interface PostingDefaultsRow {
  venue_location: string | null;
  venue_latitude: number | string | null;
  venue_longitude: number | string | null;
}

const DEFAULT_GEO_RADIUS_MILES: GeoRadiusMiles = 3;
const VALID_GEO_RADII: readonly GeoRadiusMiles[] = [1, 3, 5, 10];
const VALID_AUDIENCE_MODES: readonly AudienceMode[] = ['local_only', 'local_interests'];
const TRACKABLE_BOOKING_HOSTS = new Set(['the-anchor.pub', 'www.the-anchor.pub']);
const TRACKABLE_SHORT_LINK_HOSTS = new Set(['l.the-anchor.pub', 'vip-club.uk', 'www.vip-club.uk']);
const ATTRIBUTION_QUERY_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'fbclid',
  'gclid',
  'short_code',
] as const;

interface PublishAdAccountRow {
  meta_account_id: string;
  meta_pixel_id: string | null;
  conversion_event_name: string | null;
  conversion_optimisation_enabled: boolean | null;
  // The ad account's time zone as saved from Meta's timezone_name. A delivery schedule is
  // sent in ADVERTISER time, so it is only published when this is Europe/London.
  timezone?: string | null;
}

interface PublishConversionSetup {
  pixelId: string;
  customEventType: 'PURCHASE';
}

function isEventCampaign(campaign: CampaignRow): boolean {
  return campaign.campaign_kind === 'event';
}

function isFoodBookingCampaign(campaign: CampaignRow): boolean {
  return campaign.campaign_kind === 'food_booking';
}

/**
 * Both event and food_booking campaigns force the BOOK_NOW call-to-action on their
 * creatives regardless of the stored ad CTA — they are inherently booking flows.
 */
function forcesBookNowCta(campaign: CampaignRow): boolean {
  return isEventCampaign(campaign) || isFoodBookingCampaign(campaign);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isTrustedShortLink(parsed: URL): boolean {
  return TRACKABLE_SHORT_LINK_HOSTS.has(parsed.hostname.toLowerCase());
}

function isAnchorUrlWithAttribution(parsed: URL): boolean {
  const hostname = parsed.hostname.toLowerCase();
  if (!TRACKABLE_BOOKING_HOSTS.has(hostname)) return false;
  return ATTRIBUTION_QUERY_KEYS.some((key) => Boolean(parsed.searchParams.get(key)));
}

function candidateUrlHasPaidAttribution(value: unknown): boolean {
  const candidate = stringValue(value);
  if (!candidate) return false;

  try {
    const parsed = new URL(candidate);
    return isTrustedShortLink(parsed) || isAnchorUrlWithAttribution(parsed);
  } catch {
    return false;
  }
}

function sourceSnapshotHasPaidAttribution(sourceSnapshot?: Record<string, unknown> | null): boolean {
  if (!sourceSnapshot) return false;
  if (stringValue(sourceSnapshot.shortCode)) return true;

  return [
    sourceSnapshot.paidCtaUrl,
    sourceSnapshot.utmDestinationUrl,
    sourceSnapshot.metaAdsShortLink,
    sourceSnapshot.metaAdsDestinationUrl,
  ].some(candidateUrlHasPaidAttribution);
}

function isTrackableBookingDestination(campaign: CampaignRow): boolean {
  const snapshot = campaign.source_snapshot ?? {};
  if (isEventCampaign(campaign)) return true;
  if (stringValue(snapshot.shortCode)) return true;

  const candidateUrls = [
    campaign.destination_url,
    snapshot.originalDestinationUrl,
    snapshot.utmDestinationUrl,
    snapshot.paidCtaUrl,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);

  return candidateUrls.some((candidate) => {
    try {
      const hostname = new URL(candidate).hostname.toLowerCase();
      return TRACKABLE_BOOKING_HOSTS.has(hostname) || TRACKABLE_SHORT_LINK_HOSTS.has(hostname);
    } catch {
      return false;
    }
  });
}

function buildPublishConversionSetup(
  campaign: CampaignRow,
  adAccount: PublishAdAccountRow,
): PublishConversionSetup | null {
  if (!isTrackableBookingDestination(campaign)) return null;

  const readiness = buildConversionReadiness(adAccount);
  if (!readiness.ready || !readiness.pixelId) return null;

  return {
    pixelId: readiness.pixelId,
    customEventType: 'PURCHASE',
  };
}

function shouldRequireBookingConversionSetup(campaign: CampaignRow): boolean {
  if (isEventCampaign(campaign)) return true;
  if (isFoodBookingCampaign(campaign)) return true;
  if (campaign.objective === 'OUTCOME_SALES') return true;
  if (campaign.source_snapshot?.bookingConversionOptimised === true) return true;
  return false;
}

function validateBookingConversionPreflight(
  campaign: CampaignRow,
  adAccount: PublishAdAccountRow,
  conversionSetup: PublishConversionSetup | null,
): string | null {
  if (!shouldRequireBookingConversionSetup(campaign) || conversionSetup) return null;

  const readiness = buildConversionReadiness(adAccount);

  // Conversion optimisation switched off deliberately is a choice, not a misconfiguration:
  // event campaigns fall back to traffic optimisation instead of being blocked. A pixel that
  // is missing or pointing at the wrong event still blocks, because that is an accident.
  // food_booking has no traffic fallback (see food-materialise.ts) so it blocks either way.
  if (!readiness.enabled && !isFoodBookingCampaign(campaign)) return null;

  const issueText = readiness.issues.length
    ? readiness.issues.join(' ')
    : 'Meta conversion tracking is not ready.';

  return `Booking campaigns are blocked until conversion tracking is ready. ${issueText} Configure the Meta pixel and Purchase event in Connections before spending.`;
}

/**
 * A stored delivery schedule must still pass every rule (it is untrusted jsonb, and the
 * campaign's budget or dates may not suit it), and the ad account must be on Europe/London,
 * because the schedule is sent in the ad account's time (ADVERTISER). Runs before any Meta
 * call. Campaigns without a schedule are not checked, so they publish exactly as before.
 */
function validateDeliverySchedulePreflight(
  campaign: CampaignRow,
  adAccount: PublishAdAccountRow,
): string | null {
  if (campaign.delivery_schedule === null || campaign.delivery_schedule === undefined) return null;

  const scheduleError = validateDeliverySchedule(campaign.delivery_schedule, {
    campaignKind: campaign.campaign_kind,
    budgetType: campaign.budget_type,
    startDate: campaign.start_date,
    endDate: campaign.end_date,
  });
  if (scheduleError) {
    return `This campaign's delivery days and hours cannot be published: ${scheduleError}`;
  }

  if (adAccount.timezone !== DELIVERY_SCHEDULE_TIMEZONE) {
    const current = adAccount.timezone ? `is ${adAccount.timezone}` : 'is not recorded';
    return `Delivery days and hours run on the Meta ad account's time zone, which ${current}. It must be ${DELIVERY_SCHEDULE_TIMEZONE}: change it in Meta if needed, select the ad account again in Connections, then publish.`;
  }

  return null;
}

/**
 * Confirm Meta stored the delivery schedule it was sent for this ad set. Throws on a
 * mismatch or a failed read, which sends publishCampaign into its rollback (pause what was
 * created, return the campaign to draft) before anything is switched on.
 */
async function verifyMetaAdSetSchedule(args: {
  metaAdSetId: string;
  adSetName: string;
  accessToken: string;
  expected: MetaAdSetScheduleEntry[];
  description: string;
}): Promise<void> {
  const readBack = await fetchMetaAdSetSchedule(args.metaAdSetId, args.accessToken);
  if (metaAdSetScheduleMatches(args.expected, readBack)) return;

  logger.error('Meta delivery schedule mismatch', undefined, {
    metaAdSetId: args.metaAdSetId,
    expected: args.expected,
    pacingType: readBack.pacingType,
    adsetSchedule: readBack.adsetSchedule,
  });
  throw new OwnerError(
    `Meta did not confirm the delivery schedule for "${args.adSetName}" (expected ${args.description}, UK time). Nothing was switched on and the campaign is back in draft.`,
  );
}

// ---------------------------------------------------------------------------
// publishCampaign
// ---------------------------------------------------------------------------

/**
 * Publishes a DRAFT campaign to Meta Ads Manager.
 *
 * Sequence:
 *  1. Fetch campaign (verify ownership)
 *  2. Fetch ad account token + account id
 *  3. Check token expiry
 *  4. Fetch Facebook page connection for pageId
 *  5. Fetch ad_sets with nested ads
 *  6. Create Meta campaign (PAUSED while building) — store meta_campaign_id
 *  7. For each ad_set: create Meta ad set (with its delivery schedule, if any, which
 *     is read back from Meta and must match), then for each ad with a media asset
 *     upload image → create creative → create ad (ACTIVE)
 *  8. Activate Meta ads, ad sets, and campaign after all objects are ready
 *  9. Mark local campaign ACTIVE on success
 *
 * Partial-failure resume: if meta_campaign_id / meta_adset_id / meta_ad_id are
 * already set the corresponding Meta object is skipped — allowing the Retry
 * button to pick up where a previous attempt left off.
 *
 * On any error a best-effort rollback pauses all created Meta objects and
 * resets the local campaign status to DRAFT before returning { error }.
 */
const logger = createLogger('publish-campaign');

/** A read that failed: the detail is logged and the owner gets plain words. */
function couldNotLoad(what: string, error: unknown): { error: string } {
  logger.error(`could not read ${what}`, toLoggableError(error));
  return { error: `Could not load ${what}. Nothing was published. Please try again.` };
}

/** One row asked for and none there is not a failed read: the check after it says what is missing. */
const NO_ROW = 'PGRST116';

// Fix D7: Map raw Meta error messages to human-readable text.
function mapMetaErrorToUserMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Failed to publish campaign.';
  if (err instanceof MetaApiError && err.userMessage) {
    return err.userTitle ? `${err.userTitle}: ${err.userMessage}` : err.userMessage;
  }
  if (message.includes('Invalid parameter')) {
    return 'Meta rejected the campaign configuration — please check your ad account settings and retry.';
  }
  if (message.includes('Error validating access token') || message.includes('access token')) {
    return 'Your Meta Ads sign-in has expired. Please reconnect your Meta Ads account in Connections.';
  }
  if (message.includes('permission')) {
    return 'Your Meta Ads account does not have permission to create campaigns. Check your Business Manager access.';
  }
  return ownerMessage(err, 'Publishing did not finish. Check the campaign and Ads Manager, then try again.');
}

function getRawErrorMessage(err: unknown): string {
  if (err instanceof MetaApiError) {
    return [
      err.message,
      `code=${err.code}`,
      err.subcode ? `subcode=${err.subcode}` : null,
      err.userTitle ? `user_title=${err.userTitle}` : null,
      err.userMessage ? `user_message=${err.userMessage}` : null,
    ].filter(Boolean).join(' | ');
  }

  return err instanceof Error ? err.message : String(err);
}

function uniqueTargetingQueries(venueLocation: string | null | undefined): string[] {
  const trimmed = venueLocation?.trim();
  if (!trimmed) return [];

  const candidates = [
    trimmed,
    trimmed.split(',')[0]?.trim(),
  ].filter((value): value is string => Boolean(value));

  return Array.from(new Set(candidates));
}

function normalizeGeoRadiusMiles(value: number | null | undefined): GeoRadiusMiles {
  if ((VALID_GEO_RADII as readonly number[]).includes(value ?? 0)) {
    return value as GeoRadiusMiles;
  }

  return DEFAULT_GEO_RADIUS_MILES;
}

function normalizeAudienceMode(value: string | null | undefined): AudienceMode {
  if ((VALID_AUDIENCE_MODES as readonly string[]).includes(value ?? '')) {
    return value as AudienceMode;
  }

  return 'local_only';
}

function buildLocalTargeting(
  location: MetaGeoLocation,
  radiusMiles: GeoRadiusMiles,
): Record<string, unknown> | null {
  const key = location.key?.trim();
  if (!key || location.country_code !== 'GB') return null;

  if (location.type === 'city' || location.type === 'subcity') {
    return {
      age_min: 18,
      age_max: 65,
      geo_locations: {
        cities: [
          {
            key,
            radius: radiusMiles,
            distance_unit: 'mile',
          },
        ],
        location_types: ['home', 'recent'],
      },
    };
  }

  return null;
}

function buildCoordinateTargeting(
  latitude: number,
  longitude: number,
  radiusMiles: GeoRadiusMiles,
): Record<string, unknown> {
  return {
    age_min: 18,
    age_max: 65,
    geo_locations: {
      custom_locations: [
        {
          latitude,
          longitude,
          radius: radiusMiles,
          distance_unit: 'mile',
          country: 'GB',
        },
      ],
      location_types: ['home', 'recent'],
    },
  };
}

function normaliseCoordinate(value: number | string | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isUkCoordinatePair(latitude: number, longitude: number): boolean {
  return latitude >= 49 && latitude <= 61 && longitude >= -9 && longitude <= 2;
}

async function resolveLocalMetaTargeting(
  accessToken: string,
  postingDefaults: PostingDefaultsRow | null | undefined,
  radiusMiles: GeoRadiusMiles,
): Promise<Record<string, unknown>> {
  const latitude = normaliseCoordinate(postingDefaults?.venue_latitude);
  const longitude = normaliseCoordinate(postingDefaults?.venue_longitude);
  if (latitude !== null && longitude !== null) {
    if (!isUkCoordinatePair(latitude, longitude)) {
      throw new OwnerError('Set valid UK Meta Ads latitude and longitude in Settings before publishing paid ads.');
    }
    return buildCoordinateTargeting(latitude, longitude, radiusMiles);
  }

  const venueLocation = postingDefaults?.venue_location;
  const queries = uniqueTargetingQueries(venueLocation);
  if (queries.length === 0) {
    throw new OwnerError('Set Meta Ads latitude and longitude in Settings before publishing paid ads.');
  }

  for (const query of queries) {
    let locations: MetaGeoLocation[];
    try {
      locations = await searchMetaGeoLocations(accessToken, query, { countryCode: 'GB', limit: 10 });
    } catch (error) {
      logger.error('could not resolve local Meta targeting', toLoggableError(error), { query });
      continue;
    }

    const city = locations.find((location) => location.country_code === 'GB' && (location.type === 'city' || location.type === 'subcity'));
    const targeting = city ? buildLocalTargeting(city, radiusMiles) : null;
    if (targeting) return targeting;
  }

  throw new OwnerError(`Meta could not resolve "${queries[0]}" as a UK town or city for local targeting. Add Meta Ads latitude and longitude in Settings and retry.`);
}

function buildPublishTargeting(
  localTargeting: Record<string, unknown>,
  audienceMode: AudienceMode,
  resolvedInterests: ResolvedMetaInterest[],
): Record<string, unknown> {
  if (audienceMode === 'local_only') {
    return localTargeting;
  }

  const interests = normaliseResolvedInterests(resolvedInterests);
  if (interests.length === 0) {
    throw new OwnerError('No Meta interests were resolved. Switch Audience to Local only and regenerate before publishing.');
  }

  return applyInterestTargeting(localTargeting, interests);
}

/**
 * Resolve an ad set's Meta `start_time`. food_booking ad sets carry an intra-day
 * `ads_start_time` (HH:MM London-local) so the window opens mid-day; everything else
 * starts at London midnight on the phase/campaign start date (unchanged behaviour).
 */
function resolveAdSetStartTime(adSet: AdSetRow, campaign: CampaignRow): string {
  const phaseStart = adSet.phase_start ?? campaign.start_date;
  return adSet.ads_start_time
    ? toLondonDateTime(phaseStart, adSet.ads_start_time)
    : toMidnightLondon(phaseStart);
}

/**
 * Resolve the campaign-level flight end for a CBO lifetime budget: the latest ad set's
 * end calendar date (phase_end, falling back to phase_start) plus one day, as London
 * midnight in UTC. Meta requires this `end_time` whenever a campaign lifetime budget is
 * set. Returns undefined when no ad set date is available (caller then falls back to the
 * campaign end_date if present).
 */
function resolveCampaignFlightEndTime(campaign: CampaignRow, adSets: AdSetRow[]): string | undefined {
  const latestDate = adSets
    .map((adSet) => adSet.phase_end ?? adSet.phase_start)
    .filter((date): date is string => Boolean(date))
    .sort((a, b) => a.localeCompare(b))
    .at(-1);

  const flightEndDate = latestDate ?? campaign.end_date ?? undefined;
  return flightEndDate ? toNextMidnightLondon(flightEndDate) : undefined;
}

function resolveAdSetEndTime(adSet: AdSetRow, campaign: CampaignRow): string | undefined {
  const phaseStart = adSet.phase_start ?? campaign.start_date;

  if (adSet.ads_stop_time) {
    return toLondonDateTime(adSet.phase_end ?? phaseStart, adSet.ads_stop_time);
  }

  if (adSet.phase_end) {
    return toNextMidnightLondon(adSet.phase_end);
  }

  if (adSet.phase_start) {
    return toNextMidnightLondon(adSet.phase_start);
  }

  return campaign.end_date ? toNextMidnightLondon(campaign.end_date) : undefined;
}

async function ensureAdAttributionKeys(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  campaign: CampaignRow,
  adSets: AdSetRow[],
) {
  for (const adSet of adSets) {
    const ads = Array.isArray(adSet.ads) ? adSet.ads : [];
    for (const [index, ad] of ads.entries()) {
      if (ad.utm_content_key?.trim() && ad.creative_variant_key?.trim() && ad.creative_format?.trim()) {
        continue;
      }

      const creativeFormat = normaliseCreativeFormat(ad.creative_format, index);
      const creativeVariantKey = ad.creative_variant_key?.trim() || buildCreativeVariantKey({
        campaignName: campaign.name,
        adSetName: adSet.name,
        adName: ad.name,
        angle: ad.angle,
        creativeFormat,
      });
      const utmContentKey = ad.utm_content_key?.trim() || buildAdUtmContentKey({
        campaignName: campaign.name,
        adSetName: adSet.name,
        adName: ad.name,
        angle: ad.angle,
        creativeFormat,
      });

      ad.creative_format = creativeFormat;
      ad.creative_variant_key = creativeVariantKey;
      ad.utm_content_key = utmContentKey;

      await mustWrite(
        supabase
          .from('ads')
          .update({
            creative_format: creativeFormat,
            creative_variant_key: creativeVariantKey,
            utm_content_key: utmContentKey,
          })
          .eq('id', ad.id)
          .select('id'),
        'the ad tracking keys',
      );
    }
  }
}

const PUBLISH_BUSY = 'This campaign is already being published. Wait a few minutes, then check again.';
const INTERRUPTED =
  'Publishing was interrupted while the ads were being switched on. Press Check on Meta, or Pause campaign.';

/**
 * Publish a draft to Meta. Owners only. `confirmed` is the spend the owner was shown and
 * agreed to, and must match what is saved. One publish at a time per campaign.
 */
export async function publishCampaign(
  campaignId: string,
  confirmed?: SpendTerms,
): Promise<{ success?: boolean; error?: string }> {
  const ctx = await requireFeatureContext('paidAds');
  const refused = await refusePaidAction(ctx, { owner: true, capability: 'publish' });
  if (refused) return { error: refused };
  const { accountId } = ctx;
  const supabase = createServiceSupabaseClient();

  // ── 1. Claim the campaign, and work from the row the claim returned ─────

  const columns =
    'id, account_id, meta_campaign_id, name, objective, special_ad_category, budget_type, budget_amount, geo_radius_miles, audience_mode, resolved_interests, campaign_kind, source_snapshot, start_date, end_date, destination_url, delivery_schedule, status, archived_at, publish_started_at';
  let claimed: { claim: string; row: CampaignRow } | null;
  try {
    claimed = await claimPublish<CampaignRow>(supabase, campaignId, accountId, { columns, status: 'DRAFT' });
  } catch (claimError) {
    logger.error('could not claim the campaign', toLoggableError(claimError));
    return { error: 'Could not start publishing. Nothing was published. Please try again.' };
  }
  if (!claimed) {
    const { data, error } = await supabase
      .from('meta_campaigns')
      .select('status, archived_at')
      .eq('id', campaignId)
      .eq('account_id', accountId)
      .single<{ status: string; archived_at: string | null }>();
    if (error && error.code !== NO_ROW) return couldNotLoad('the campaign', error);
    if (!data || data.archived_at) return { error: 'Campaign not found.' };
    return {
      error: data.status === 'DRAFT'
        ? PUBLISH_BUSY
        : 'Only a draft can be published. Refresh the page to see where this campaign is.',
    };
  }
  const { claim, row: campaign } = claimed;

  if (!spendMatches(confirmed, {
    budgetType: campaign.budget_type,
    budgetAmount: Number(campaign.budget_amount),
    startDate: campaign.start_date,
    endDate: campaign.end_date,
  })) {
    await releasePublish(supabase, campaignId, accountId, claim);
    return { error: 'The budget or dates do not match what you confirmed. Refresh the page and publish again.' };
  }

  // Helper: persist publish_error to DB. A failure is logged: we are already on an error path.
  const setPublishError = async (message: string) => {
    try {
      const { error } = await supabase
        .from('meta_campaigns')
        .update({ publish_error: message })
        .eq('id', campaignId)
        .eq('account_id', accountId)
        // A pause cancels the claim, and its message then stands.
        .eq('publish_started_at', claim);
      if (error) logger.error('failed to save the publish error', toLoggableError(error));
    } catch (error) {
      logger.error('failed to save the publish error', toLoggableError(error));
    }
  };

  try {
    const result = await runPublish({ supabase, accountId, campaignId, campaign, claim });
    if (result.error) await setPublishError(result.error);
    return result;
  } catch (error) {
    // A sign-in redirect goes through without being saved as the publish error.
    unstable_rethrow(error);
    logger.error('publish failed', toLoggableError(error), { detail: getRawErrorMessage(error) });
    const message = mapMetaErrorToUserMessage(error);
    await setPublishError(message);
    return { error: message };
  } finally {
    await releasePublish(supabase, campaignId, accountId, claim);
    revalidatePath('/campaigns');
    revalidatePath(`/campaigns/${campaignId}`);
  }
}

async function runPublish(args: {
  supabase: ReturnType<typeof createServiceSupabaseClient>;
  accountId: string;
  campaignId: string;
  campaign: CampaignRow;
  claim: string;
}): Promise<{ success?: boolean; error?: string }> {
  const { supabase, accountId, campaignId, campaign, claim } = args;

  // Track every Meta object id we successfully create so we can roll back.
  const createdMetaObjects: string[] = [];
  const activatedMetaObjects: string[] = [];

  // ── 2. Fetch ad account (access token + account id) ──────────────────────

  const { data: adAccount, error: adAccountError } = await supabase
    .from('meta_ad_accounts')
    .select('meta_account_id, meta_pixel_id, conversion_event_name, conversion_optimisation_enabled, timezone')
    .eq('account_id', accountId)
    .single<PublishAdAccountRow>();

  if (adAccountError && adAccountError.code !== NO_ROW) return couldNotLoad('your Meta Ads account', adAccountError);

  let accessToken: string | null = null;
  if (adAccount) {
    try {
      ({ accessToken } = await getMetaAdAccountTokens(supabase, accountId));
    } catch (tokenError) {
      logger.error('could not load the Meta Ads token', toLoggableError(tokenError));
      return { error: 'Your Meta Ads sign-in could not be loaded. Reconnect it in Connections.' };
    }
  }

  if (!adAccount || !accessToken) {
    return { error: 'Meta Ads account not connected. Please reconnect in Connections.' };
  }

  const { meta_account_id: adAccountId } = adAccount;

  // A draft with a Meta campaign is left from an earlier run. Nothing carries on until Meta
  // confirms that what it holds is paused.
  if (campaign.meta_campaign_id) {
    const stop = await stopOnMeta(campaign.meta_campaign_id, accessToken, adAccountId);
    if (!stop.stopped) {
      await mustWrite(
        supabase
          .from('meta_campaigns')
          .update({ status: 'NEEDS_ATTENTION', archived_at: null })
          .eq('id', campaignId)
          .eq('account_id', accountId)
          .select('id'),
        'the campaign status',
      );
      return { error: `An earlier publish did not finish and Meta did not confirm the campaign is paused. ${stop.reason}` };
    }
  }
  const conversionSetup = buildPublishConversionSetup(campaign, adAccount);
  // A draft generated while conversion optimisation was on still carries OUTCOME_SALES and
  // OFFSITE_CONVERSIONS. Publishing that after the switch would ask Meta to optimise for
  // conversions with no pixel attached, which it rejects, so coerce the pair to traffic.
  const trafficFallback = !conversionSetup && !buildConversionReadiness(adAccount).enabled;
  const publishObjective = conversionSetup
    ? 'OUTCOME_SALES'
    : trafficFallback
      ? 'OUTCOME_TRAFFIC'
      : campaign.objective;

  // ── 3. Token expiry check (separate query) ────────────────────────────────

  const { data: tokenRow, error: tokenRowError } = await supabase
    .from('meta_ad_accounts')
    .select('token_expires_at')
    .eq('account_id', accountId)
    .single<{ token_expires_at: string | null }>();

  if (tokenRowError && tokenRowError.code !== NO_ROW) return couldNotLoad('your Meta Ads account', tokenRowError);

  if (tokenRow?.token_expires_at && new Date(tokenRow.token_expires_at) < new Date()) {
    return {
      error:
        'Your Meta Ads sign-in has expired. Please reconnect your Meta Ads account in Connections.',
    };
  }

  // ── 4. Facebook page connection ───────────────────────────────────────────

  const { data: fbConnection, error: fbError } = await supabase
    .from('social_connections')
    .select('metadata')
    .eq('account_id', accountId)
    .eq('provider', 'facebook')
    .single<{ metadata: { pageId?: string } | null }>();

  if (fbError && fbError.code !== NO_ROW) return couldNotLoad('your Facebook connection', fbError);

  const pageId = fbConnection?.metadata?.pageId;
  if (!pageId) {
    return { error: 'Facebook Page not connected. Please connect Facebook in Connections.' };
  }

  const { data: postingDefaults, error: defaultsError } = await supabase
    .from('posting_defaults')
    .select('venue_location, venue_latitude, venue_longitude')
    .eq('account_id', accountId)
    .maybeSingle<PostingDefaultsRow>();
  if (defaultsError) return couldNotLoad('your venue details', defaultsError);

  // ── 5. Fetch ad_sets with nested ads ──────────────────────────────────────

  // Returns an array of ad_sets for this campaign.
  // We cast via `unknown` to safely handle the array result Supabase returns.
  const adSetsResult = await supabase
    .from('ad_sets')
    .select(
      'id, meta_adset_id, name, targeting, optimisation_goal, bid_strategy, budget_amount, phase_start, phase_end, adset_media_asset_id, ads_stop_time, ads_start_time, service_key, decision_stage, budget_weight, ads(id, status, meta_ad_id, meta_creative_id, name, headline, primary_text, description, cta, media_asset_id, angle, creative_format, creative_variant_key, utm_content_key)',
    )
    .eq('campaign_id', campaignId);

  if (adSetsResult?.error) return couldNotLoad('the ad sets', adSetsResult.error);
  const adSets: AdSetRow[] = Array.isArray(adSetsResult?.data) ? (adSetsResult.data as unknown as AdSetRow[]) : [];
  await ensureAdAttributionKeys(supabase, campaign, adSets);

  if (campaign.destination_url) {
    try {
      const trackedSourceSnapshot = await ensureManagementMetaAdVariantLinks({
        campaignKind: campaign.campaign_kind,
        campaignName: campaign.name,
        destinationUrl: campaign.destination_url,
        sourceSnapshot: campaign.source_snapshot,
        variants: collectManagementMetaAdVariants({
          campaignName: campaign.name,
          adSets,
        }),
      });
      campaign.source_snapshot = trackedSourceSnapshot;
      await mustWrite(
        supabase
          .from('meta_campaigns')
          .update({ source_snapshot: trackedSourceSnapshot })
          .eq('id', campaignId)
          .eq('account_id', accountId)
          .select('id'),
        'the campaign click links',
      );
    } catch (error) {
      // A sign-in redirect goes through without being saved as the publish error.
      unstable_rethrow(error);
      logger.error('could not create the campaign click links', toLoggableError(error));
      const message = ownerMessage(error, 'The campaign click links could not be created, so nothing was published. Please try again.');
      return { error: message };
    }
  }

  const preflightError =
    validatePublishPreflight(campaign, adSets) ??
    validateBookingConversionPreflight(campaign, adAccount, conversionSetup) ??
    validateDeliverySchedulePreflight(campaign, adAccount) ??
    validateSpendWithinBudget(campaign, adSets);
  if (preflightError) {
    return { error: preflightError };
  }

  const baseLinkUrl = campaign.destination_url as string;

  // The preflight has validated any stored schedule, so this is either a valid schedule or
  // null. Null keeps ad set creation exactly as it was: no schedule field and no read-back.
  const deliverySchedule = isDeliverySchedule(campaign.delivery_schedule)
    ? normaliseDeliverySchedule(campaign.delivery_schedule)
    : null;
  const metaAdSetSchedule = deliverySchedule ? toMetaAdSetSchedule(deliverySchedule) : null;

  let metaCampaignId: string | null = campaign.meta_campaign_id ?? null;

  try {
    // Audit: a genuine publish attempt begins here (after all pre-publish validation has
    // passed and before any Meta object is created). Applies to every campaign kind.
    await logPublishAuditEvent({
      accountId,
      operationType: 'publish_attempt',
      resourceType: 'content_item',
      resourceId: campaignId,
      details: { campaignKind: campaign.campaign_kind, resuming: Boolean(campaign.meta_campaign_id) },
    });

    const localTargeting = await resolveLocalMetaTargeting(
      accessToken,
      postingDefaults,
      normalizeGeoRadiusMiles(campaign.geo_radius_miles),
    );
    const publishTargeting = buildPublishTargeting(
      localTargeting,
      normalizeAudienceMode(campaign.audience_mode),
      normaliseResolvedInterests(campaign.resolved_interests),
    );
    const metaAdSetIdsToActivate = new Set<string>();
    const metaAdIdsToActivate = new Set<string>();

    // food_booking budgets live on the campaign (CBO); event/evergreen keep per-ad-set
    // budgets. This single flag drives BOTH the campaign-level CBO params and the Phase 3
    // spend caps below, so caps can never be computed for a non-CBO publish path (F10).
    const usesCampaignBudget = isFoodBookingCampaign(campaign);

    // Phase 3 (3b): under the food optimisation flag, derive per-ad-set min/max spend caps
    // from each ad set's stored budget_weight so demand-heavy windows are guaranteed a slice
    // of the shared CBO budget. Computed BEFORE any Meta object is created so its preflight
    // (the floored minimums must fit the campaign budget) fails the whole publish cleanly,
    // leaving nothing to clean up. When the flag is off — or the campaign does not use
    // campaign-level CBO — this Map stays empty and ad-set creation is byte-for-byte unchanged.
    const adSetSpendCaps = new Map<string, { minBudget: number; maxBudget: number }>();
    if (usesCampaignBudget && featureFlags.foodOptimisation) {
      const capResult = computeAdSetSpendCaps({
        adSets: adSets.map((adSet) => ({
          ref: adSet.id,
          budgetWeight: typeof adSet.budget_weight === 'number' ? adSet.budget_weight : 0,
        })),
        campaignBudget: Number(campaign.budget_amount),
      });
      if (capResult.error) {
        return { error: capResult.error };
      }
      for (const cap of capResult.caps) {
        adSetSpendCaps.set(cap.adSetRef, { minBudget: cap.minBudget, maxBudget: cap.maxBudget });
      }
    }

    // ── 6. Create Meta campaign (or resume if already created) ────────────────

    // Resuming after a partial failure reuses the existing Meta campaign.
    if (!metaCampaignId) {
      // food_booking uses campaign-level CBO: the campaign owns one budget and Meta shares
      // it across the many short, overlapping ad-set windows. The campaign budget field must
      // match budget_type (DAILY→daily_budget, LIFETIME→lifetime_budget); a lifetime budget
      // additionally requires a campaign end_time (the flight end). Event/evergreen keep
      // per-ad-set budgets (CBO flag omitted), so behaviour is unchanged for them.
      const cboParams: Partial<CreateCampaignParams> = usesCampaignBudget
        ? campaign.budget_type === 'DAILY'
          ? { useCampaignBudgetOptimization: true, dailyBudget: Number(campaign.budget_amount) }
          : {
              useCampaignBudgetOptimization: true,
              lifetimeBudget: Number(campaign.budget_amount),
              endTime: resolveCampaignFlightEndTime(campaign, adSets),
            }
        : {};
      const metaCampaign = await createMetaCampaign({
        accessToken,
        adAccountId,
        name: campaign.name,
        objective: publishObjective,
        specialAdCategory: campaign.special_ad_category,
        status: 'PAUSED',
        ...cboParams,
      });

      metaCampaignId = metaCampaign.id;
      createdMetaObjects.push(metaCampaignId);

      // Persist meta_campaign_id immediately.
      await mustWrite(
        supabase
          .from('meta_campaigns')
          .update({ meta_campaign_id: metaCampaignId, objective: publishObjective })
          .eq('id', campaignId)
          .eq('account_id', accountId)
          .select('id'),
        `the Meta campaign id ${metaCampaignId}`,
      );
    }

    // ── 7. Process each ad set ────────────────────────────────────────────────

    let successfulAdSets = 0; // Fix D5: track how many ad sets were successfully created
    // CBO campaigns skip per-ad-set allocation entirely and send no daily/lifetime budget
    // on each ad set (usesCampaignBudget is hoisted above the spend-cap computation).
    const adSetBudgets = usesCampaignBudget
      ? new Map<string, number>()
      : new Map(Array.from(splitBudgetPence(campaign, adSets), ([id, pence]) => [id, pence / 100]));

    for (const adSet of adSets) {
      const budgetAmount = adSetBudgets.get(adSet.id) ?? Number(campaign.budget_amount);
      const isDaily = campaign.budget_type === 'DAILY';
      const optimisationGoal = conversionSetup
        ? 'OFFSITE_CONVERSIONS'
        : trafficFallback
          ? 'LINK_CLICKS'
          : adSet.optimisation_goal;
      const promotedObject = conversionSetup
        ? {
            pixel_id: conversionSetup.pixelId,
            custom_event_type: conversionSetup.customEventType,
          }
        : undefined;

      let metaAdSetId: string;

      // Phase 3 (3b): caps for this ad set, present only when the food optimisation flag
      // computed them. When undefined, no cap fields are passed and the ad set is created
      // exactly as before (flag-off path is unchanged).
      const adSetCap = adSetSpendCaps.get(adSet.id);

      if (adSet.meta_adset_id) {
        // Already published — skip creation, reuse existing ID.
        metaAdSetId = adSet.meta_adset_id;
        successfulAdSets++; // Fix D5: count resumed ad sets as successful
      } else {
        const metaAdSet = await createMetaAdSet({
          accessToken,
          adAccountId,
          campaignId: metaCampaignId,
          name: adSet.name,
          targeting: publishTargeting,
          optimisationGoal,
          bidStrategy: adSet.bid_strategy,
          // CBO campaigns (food_booking) carry the budget on the campaign, so ad sets
          // send no budget; other campaigns keep their per-ad-set daily/lifetime budget.
          dailyBudget: usesCampaignBudget ? undefined : isDaily ? budgetAmount : undefined,
          lifetimeBudget: usesCampaignBudget ? undefined : !isDaily ? budgetAmount : undefined,
          // Phase 3 (3b): per-ad-set CBO spend caps, only when the flag computed them for
          // this ad set. Caps are only ever computed under usesCampaignBudget (F10), so a
          // present cap implies the parent campaign owns the budget. The Meta client only
          // emits caps when parentUsesCampaignBudgetOptimization is set; we pass the whole
          // trio together so the flag-off path sends nothing new.
          parentUsesCampaignBudgetOptimization: adSetCap ? true : undefined,
          minBudget: adSetCap?.minBudget,
          maxBudget: adSetCap?.maxBudget,
          startTime: resolveAdSetStartTime(adSet, campaign),
          endTime: resolveAdSetEndTime(adSet, campaign),
          status: 'PAUSED',
          promotedObject,
          // Evergreen delivery schedule (day parting). Only present when the campaign has
          // one, so every other ad set is created with exactly the fields it had before.
          ...(metaAdSetSchedule ? { schedule: metaAdSetSchedule } : {}),
        });

        metaAdSetId = metaAdSet.id;
        createdMetaObjects.push(metaAdSetId);
        successfulAdSets++; // Fix D5: increment on successful ad set creation

        await mustWrite(supabase
          .from('ad_sets')
          .update({
            meta_adset_id: metaAdSetId,
            status: 'ACTIVE',
            meta_status: 'ACTIVE',
            targeting: publishTargeting,
            // CBO campaigns keep ad-set budget null (budget lives on the campaign).
            budget_amount: usesCampaignBudget ? null : budgetAmount,
            optimisation_goal: optimisationGoal,
          })
          .eq('id', adSet.id)
          .select('id'), `the Meta ad set id ${metaAdSetId}`);
      }

      // Scheduled campaigns: confirm Meta holds the schedule before this ad set gets ads or
      // anything is switched on. Covers a resumed ad set too, so a retry never activates one
      // created without the schedule. A mismatch throws into the rollback below.
      if (metaAdSetSchedule && deliverySchedule) {
        await verifyMetaAdSetSchedule({
          metaAdSetId,
          adSetName: adSet.name,
          accessToken,
          expected: metaAdSetSchedule,
          description: describeDeliverySchedule(deliverySchedule),
        });
      }

      metaAdSetIdsToActivate.add(metaAdSetId);

      // ── Process each ad in the set ──────────────────────────────────────────

      const ads: AdRow[] = Array.isArray(adSet.ads) ? adSet.ads : [];

      for (const ad of ads) {
        // Resolve the effective media asset: ad-level override first, then ad-set shared image.
        const effectiveAssetId = ad.media_asset_id ?? adSet.adset_media_asset_id;

        // Skip ads already published on a previous attempt.
        if (ad.meta_ad_id) {
          // One left paused (a replacement awaiting approval) is never switched on here.
          if (ad.status !== 'PAUSED') metaAdIdsToActivate.add(ad.meta_ad_id);
          continue;
        }

        try {
          // Reuse a creative persisted by a previous attempt. The resume guard above keys only on
          // meta_ad_id, so without this a retry after createMetaAd fails would build a brand-new
          // creative (and re-upload the image) every time — leaking an orphaned creative + adimage,
          // because rollback can't pause creatives (they have no ACTIVE/PAUSED status).
          let creativeId = ad.meta_creative_id;

          if (!creativeId) {
            // Fetch asset storage path.
            const { data: assetRow, error: assetError } = await supabase
              .from('media_assets')
              .select('storage_path')
              .eq('id', effectiveAssetId)
              .eq('account_id', accountId)
              .single<{ storage_path: string }>();

            if (assetError && assetError.code !== NO_ROW) {
              logger.error('could not read an ad image', toLoggableError(assetError));
              throw new OwnerError('Could not load an ad image, so the campaign was not published. Please try again.');
            }
            if (!assetRow?.storage_path) {
              throw new OwnerError(`Creative asset is missing for ad "${ad.name}".`);
            }

            // Normalise path — strip leading bucket prefix if present.
            const storagePath = assetRow.storage_path.startsWith(`${MEDIA_BUCKET}/`)
              ? assetRow.storage_path.slice(MEDIA_BUCKET.length + 1)
              : assetRow.storage_path;

            // Create a short-lived signed URL for Meta to fetch the image.
            const { data: signed, error: signError } = await supabase.storage
              .from(MEDIA_BUCKET)
              .createSignedUrl(storagePath, 300);

            if (signError || !signed?.signedUrl) {
              throw new OwnerError(`Could not prepare creative asset for ad "${ad.name}".`);
            }

            // Upload image to Meta and retrieve hash.
            const { hash: imageHash } = await uploadMetaImage(
              adAccountId,
              accessToken,
              signed.signedUrl,
            );

            // Create ad creative.
            const fallbackUtmContentKey = ad.utm_content_key ?? buildAdUtmContentKey({
              campaignName: campaign.name,
              adSetName: adSet.name,
              adName: ad.name,
              angle: ad.angle,
              creativeFormat: ad.creative_format,
            });
            const creative = await createMetaAdCreative({
              accessToken,
              adAccountId,
              name: ad.name,
              pageId,
              linkUrl: resolveAdLinkUrl({
                campaignKind: campaign.campaign_kind,
                destinationUrl: baseLinkUrl,
                sourceSnapshot: campaign.source_snapshot,
                serviceKey: adSet.service_key,
                utmContentKey: fallbackUtmContentKey,
              }),
              imageHash,
              message: ad.primary_text,
              headline: ad.headline,
              description: ad.description,
              callToActionType: forcesBookNowCta(campaign) ? 'BOOK_NOW' : ad.cta,
            });

            // Deliberately NOT pushed to createdMetaObjects: creatives have no ACTIVE/PAUSED
            // lifecycle, so the rollback pause loop would only error on them. Persisting the id
            // lets a retry reuse this creative instead of orphaning it.
            creativeId = creative.id;

            await mustWrite(
              supabase.from('ads').update({ meta_creative_id: creativeId }).eq('id', ad.id).select('id'),
              `the Meta creative id ${creativeId}`,
            );
          }

          // Create the ad itself.
          const metaAd = await createMetaAd({
            accessToken,
            adAccountId,
            name: ad.name,
            adsetId: metaAdSetId,
            creativeId,
            // Paused until everything is built, so an ad whose id is never saved stays off.
            status: 'PAUSED',
          });

          createdMetaObjects.push(metaAd.id);

          await mustWrite(
            supabase
              .from('ads')
              .update({ meta_ad_id: metaAd.id, status: 'ACTIVE', meta_status: 'ACTIVE' })
              .eq('id', ad.id)
              .select('id'),
            `the Meta ad id ${metaAd.id}`,
          );

          metaAdIdsToActivate.add(metaAd.id);
        } catch (adError) {
          logger.error(`failed to create ad "${ad.name}"`, toLoggableError(adError));
          throw adError;
        }
      }
    }

    // ── 8. Guard: ensure at least one ad set was published ───────────────────

    // Fix D5: if ad sets exist but none were created on Meta, abort rather than
    // marking the campaign ACTIVE with zero live ad sets.
    if (adSets.length > 0 && successfulAdSets === 0) {
      const noAdSetsMsg =
        'Campaign created on Meta but no ad sets could be published. This may be a configuration issue — please retry or contact support.';
      return { error: noAdSetsMsg };
    }

    // ── 9. Activate Meta objects ──────────────────────────────────────────────

    // Campaign/ad sets are created paused while the object tree is incomplete.
    // Only switch delivery on after all required ads exist. The row is marked first, so a run
    // killed here never leaves a campaign that is on at Meta and shown as a draft. A pause
    // pressed meanwhile clears the claim, which stops this write and rolls back.
    await mustWrite(
      supabase
        .from('meta_campaigns')
        .update({ status: 'NEEDS_ATTENTION', publish_error: INTERRUPTED })
        .eq('id', campaignId)
        .eq('account_id', accountId)
        .eq('publish_started_at', claim)
        .select('id'),
      'the publish progress',
    );

    for (const metaAdId of metaAdIdsToActivate) {
      await setMetaObjectStatus(metaAdId, accessToken, 'ACTIVE');
      activatedMetaObjects.push(metaAdId);
    }

    for (const metaAdSetId of metaAdSetIdsToActivate) {
      await setMetaObjectStatus(metaAdSetId, accessToken, 'ACTIVE');
      activatedMetaObjects.push(metaAdSetId);
    }

    // The last look before money can move: a pause since the start cancels the claim.
    if (!(await holdsClaim(supabase, campaignId, accountId, claim))) {
      throw new OwnerError('Publishing was stopped before the campaign was switched on.');
    }
    await setMetaObjectStatus(metaCampaignId, accessToken, 'ACTIVE');
    activatedMetaObjects.push(metaCampaignId);

    // ── 10. Mark campaign ACTIVE ──────────────────────────────────────────────

    await mustWrite(
      supabase
        .from('meta_campaigns')
        .update({ status: 'ACTIVE', meta_status: 'ACTIVE', publish_error: null, publish_started_at: null })
        .eq('id', campaignId)
        .eq('account_id', accountId)
        .eq('publish_started_at', claim)
        .select('id'),
      'the live campaign',
    );

    await logPublishAuditEvent({
      accountId,
      operationType: 'publish_success',
      resourceType: 'content_item',
      resourceId: campaignId,
      details: { campaignKind: campaign.campaign_kind, metaCampaignId },
    });

    return { success: true };
  } catch (err) {
    logger.error('publish failed', toLoggableError(err), { detail: getRawErrorMessage(err) });
    const message = mapMetaErrorToUserMessage(err); // Fix D7: map to user-friendly text

    // Audit the failure (best-effort — never let an audit insert mask the original error).
    try {
      await logPublishAuditEvent({
        accountId,
        operationType: 'publish_failure',
        resourceType: 'content_item',
        resourceId: campaignId,
        details: { campaignKind: campaign.campaign_kind, error: message },
      });
    } catch (auditErr) {
      logger.error('failed to write the publish_failure audit event', toLoggableError(auditErr));
    }

    // Roll back: the campaign first, proved by a read, because paused there nothing delivers.
    const stop = metaCampaignId ? await stopOnMeta(metaCampaignId, accessToken, adAccountId) : null;
    for (const metaObjectId of Array.from(new Set([...activatedMetaObjects, ...createdMetaObjects]))) {
      if (metaObjectId === metaCampaignId) continue;
      try {
        await pauseMetaObject(metaObjectId, accessToken);
      } catch (rollbackErr) {
        logger.error(`rollback failed for ${metaObjectId}`, toLoggableError(rollbackErr));
      }
    }

    const stopped = !stop || stop.stopped;
    const failure = stopped
      ? message
      : `${message} Meta also did not confirm that the campaign is paused, so it may be spending. Press Pause campaign, or check Ads Manager.`;

    try {
      if (metaCampaignId) {
        // Kept whatever happened to the claim: without the id nothing could stop it later.
        const { error } = await supabase
          .from('meta_campaigns')
          .update({ meta_campaign_id: metaCampaignId })
          .eq('id', campaignId)
          .eq('account_id', accountId);
        if (error) logger.error('failed to save the Meta campaign id', toLoggableError(error));
      }
      let reset = supabase
        .from('meta_campaigns')
        .update(
          stopped
            ? { status: 'DRAFT', meta_status: null, publish_error: failure }
            : // Never hidden, and written even if this run no longer holds the campaign.
              { status: 'NEEDS_ATTENTION', meta_status: null, publish_error: failure, archived_at: null },
        )
        .eq('id', campaignId)
        .eq('account_id', accountId);
      if (stopped) reset = reset.in('publish_started_at', claimStamps(claim));
      const { error } = await reset;
      if (error) logger.error('failed to reset the campaign status', toLoggableError(error));
    } catch (updateErr) {
      logger.error('failed to reset the campaign status', toLoggableError(updateErr));
    }

    return { error: failure }; // Fix D7: already mapped to user-friendly text
  }
}

/** The split Meta would be given must add up to exactly the confirmed budget. */
function validateSpendWithinBudget(campaign: CampaignRow, adSets: AdSetRow[]): string | null {
  if (isFoodBookingCampaign(campaign)) return null;
  const shares = splitBudgetPence(campaign, adSets);
  return splitError(campaign, adSets, Math.round(Number(campaign.budget_amount) * 100), adSets.map((adSet) => shares.get(adSet.id) ?? 0));
}

function validatePublishPreflight(campaign: CampaignRow, adSets: AdSetRow[]): string | null {
  const linkError = validatePublishDestination(campaign.destination_url, campaign.source_snapshot);
  if (linkError) return linkError;

  if (adSets.length === 0) {
    return 'Campaign must contain at least one ad set before publishing.';
  }

  const utmContentKeys = new Set<string>();

  for (const adSet of adSets) {
    const ads = Array.isArray(adSet.ads) ? adSet.ads : [];
    if (ads.length === 0) {
      return `Ad set "${adSet.name}" must contain at least one ad before publishing.`;
    }

    for (const ad of ads) {
      const utmContentKey = ad.utm_content_key?.trim().toLowerCase();
      if (!utmContentKey) {
        return `Ad "${ad.name}" in "${adSet.name}" needs an ad-level utm_content key before publishing.`;
      }
      if (utmContentKeys.has(utmContentKey)) {
        return `Ad "${ad.name}" uses a duplicate utm_content key. Regenerate or edit the campaign before publishing.`;
      }
      utmContentKeys.add(utmContentKey);

      const effectiveAssetId = ad.media_asset_id ?? adSet.adset_media_asset_id;
      if (!ad.meta_ad_id && !effectiveAssetId) {
        return `Ad "${ad.name}" in "${adSet.name}" needs an image before publishing.`;
      }
    }
  }

  return null;
}

function validatePublishDestination(value: string | null, sourceSnapshot: Record<string, unknown> | null): string | null {
  if (!value) {
    return 'Campaign needs a paid CTA URL before publishing.';
  }

  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return 'Paid CTA URL must use http or https.';
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'example.com' || hostname === 'www.example.com') {
      return 'Paid CTA URL cannot be the example.com placeholder.';
    }
    if (isTrustedShortLink(parsed)) return null;
    if (isAnchorUrlWithAttribution(parsed)) return null;
    if (sourceSnapshotHasPaidAttribution(sourceSnapshot)) return null;
    return 'Paid CTA URL must be a trusted Meta short link or an Anchor URL with campaign attribution.';
  } catch {
    return 'Campaign paid CTA URL is invalid.';
  }
}

// ---------------------------------------------------------------------------
// pauseCampaign
// ---------------------------------------------------------------------------

/**
 * Pauses a campaign on Meta, reads it back and records it. Owners only, and never held back
 * by billing: it stops spend.
 */
export async function pauseCampaign(
  campaignId: string,
): Promise<{ success?: boolean; error?: string }> {
  // Deliberately NOT gated on the paidAds switch: Meta keeps serving a live
  // campaign whatever this app shows, so a brand must always be able to stop
  // spend, even after its paid-ads switch is turned off.
  const ctx = await requireAuthContext();
  const refused = await refusePaidAction(ctx, { owner: true });
  if (refused) return { error: refused };

  const result = await pauseOnMeta(createServiceSupabaseClient(), ctx.accountId, campaignId);
  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${campaignId}`);
  return result;
}

export async function syncCampaignPerformance(
  campaignId: string,
): Promise<{ success: true } | { error: string }> {
  try {
    const { accountId } = await requireFeatureContext('paidAds');
    const result = await syncMetaCampaignPerformance(campaignId, { accountId });
    revalidatePath(`/campaigns/${campaignId}`);
    if (result?.failed) {
      return { error: `The campaign synced, but ${result.failed} of its ad sets or ads could not be read from Meta.` };
    }
    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('performance sync failed', toLoggableError(err), { campaignId });
    return { error: ownerMessage(err, 'Performance could not be synced from Meta. Check the Meta Ads connection and try again.') };
  }
}
