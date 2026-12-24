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
import { createServiceSupabaseClient } from '@/lib/supabase/service';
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
}

interface AdRow {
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

  console.error('[publishCampaign] Meta delivery schedule mismatch', {
    metaAdSetId: args.metaAdSetId,
    expected: args.expected,
    pacingType: readBack.pacingType,
    adsetSchedule: readBack.adsetSchedule,
  });
  throw new Error(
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
    return 'Your Meta Ads token has expired. Please reconnect your Meta Ads account in Connections.';
  }
  if (message.includes('permission')) {
    return 'Your Meta Ads account does not have permission to create campaigns. Check your Business Manager access.';
  }
  return message;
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
      throw new Error('Set valid UK Meta Ads latitude and longitude in Settings before publishing paid ads.');
    }
    return buildCoordinateTargeting(latitude, longitude, radiusMiles);
  }

  const venueLocation = postingDefaults?.venue_location;
  const queries = uniqueTargetingQueries(venueLocation);
  if (queries.length === 0) {
    throw new Error('Set Meta Ads latitude and longitude in Settings before publishing paid ads.');
  }

  for (const query of queries) {
    let locations: MetaGeoLocation[];
    try {
      locations = await searchMetaGeoLocations(accessToken, query, { countryCode: 'GB', limit: 10 });
    } catch (error) {
      console.error('[campaigns] Could not resolve local Meta targeting', {
        query,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    const city = locations.find((location) => location.country_code === 'GB' && (location.type === 'city' || location.type === 'subcity'));
    const targeting = city ? buildLocalTargeting(city, radiusMiles) : null;
    if (targeting) return targeting;
  }

  throw new Error(`Meta could not resolve "${queries[0]}" as a UK town or city for local targeting. Add Meta Ads latitude and longitude in Settings and retry.`);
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
    throw new Error('No Meta interests were resolved. Switch Audience to Local only and regenerate before publishing.');
  }

  return applyInterestTargeting(localTargeting, interests);
}

function weightAdSet(adSet: AdSetRow): number {
  const name = adSet.name.toLowerCase();
  if (name.includes('run-up') || name.includes('run up')) return 3;
  if (name.includes('day before')) return 1;
  if (name.includes('day of')) return 1;
  return 1;
}

function resolveAdSetBudgetRange(adSet: AdSetRow, campaign: CampaignRow): { start: string; end: string } {
  const start = adSet.phase_start ?? campaign.start_date;
  const end = adSet.phase_end ?? adSet.phase_start ?? campaign.end_date ?? start;
  return { start, end };
}

function hasSequentialNonOverlappingSchedule(campaign: CampaignRow, adSets: AdSetRow[]): boolean {
  if (adSets.length <= 1) return true;

  const ranges = adSets
    .map((adSet) => resolveAdSetBudgetRange(adSet, campaign))
    .sort((a, b) => a.start.localeCompare(b.start));

  return ranges.every((range, index) => {
    if (index === 0) return true;
    const previous = ranges[index - 1]!;
    return previous.end < range.start;
  });
}

function allocateAdSetBudgets(campaign: CampaignRow, adSets: AdSetRow[]): Map<string, number> {
  const budgets = new Map<string, number>();
  const campaignBudgetPence = Math.max(0, Math.round(Number(campaign.budget_amount) * 100));

  if (adSets.length === 0 || campaignBudgetPence <= 0) return budgets;

  let explicitPence = 0;
  const implicitAdSets: AdSetRow[] = [];

  for (const adSet of adSets) {
    if (adSet.budget_amount !== null && adSet.budget_amount !== undefined) {
      const budgetPence = Math.max(0, Math.round(Number(adSet.budget_amount) * 100));
      budgets.set(adSet.id, budgetPence / 100);
      explicitPence += budgetPence;
    } else {
      implicitAdSets.push(adSet);
    }
  }

  if (implicitAdSets.length === 0) return budgets;

  if (campaign.budget_type === 'DAILY' && hasSequentialNonOverlappingSchedule(campaign, implicitAdSets)) {
    for (const adSet of implicitAdSets) {
      budgets.set(adSet.id, campaignBudgetPence / 100);
    }
    return budgets;
  }

  const remainingPence = Math.max(0, campaignBudgetPence - explicitPence);
  const penceToAllocate = remainingPence > 0 ? remainingPence : campaignBudgetPence;
  const weights = implicitAdSets.map(weightAdSet);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || implicitAdSets.length;

  // Work entirely in pence so the stored ad-set budgets sum to exactly penceToAllocate and never
  // exceed the campaign budget, while each ad set still gets Meta's per-ad-set minimum.
  const MIN_AD_SET_PENCE = 100; // £1 — Meta's documented per-ad-set floor.

  // If the budget can't give every ad set the minimum, fall back to an even split. Meta enforces
  // its own minimum at create time and surfaces a clear error if the budget is genuinely too small
  // for this many ad sets.
  if (penceToAllocate < MIN_AD_SET_PENCE * implicitAdSets.length) {
    const evenPence = Math.max(MIN_AD_SET_PENCE, Math.floor(penceToAllocate / implicitAdSets.length));
    for (const adSet of implicitAdSets) {
      budgets.set(adSet.id, evenPence / 100);
    }
    return budgets;
  }

  let allocatedPence = 0;
  implicitAdSets.forEach((adSet, index) => {
    const isLast = index === implicitAdSets.length - 1;
    if (isLast) {
      // Remainder — guaranteed >= MIN because earlier shares reserved the minimum for the rest.
      budgets.set(adSet.id, Math.max(MIN_AD_SET_PENCE, penceToAllocate - allocatedPence) / 100);
      return;
    }
    // Reserve the minimum for every remaining ad set so the last can never underflow, and account
    // the floored amount actually stored — a raw un-floored share would let the total drift above
    // the campaign budget once small shares are floored up to £1.
    const remainingAfterThis = implicitAdSets.length - index - 1;
    const maxThisPence = penceToAllocate - allocatedPence - remainingAfterThis * MIN_AD_SET_PENCE;
    const weightedPence = Math.floor((penceToAllocate * weights[index]!) / totalWeight);
    const sharePence = Math.min(Math.max(MIN_AD_SET_PENCE, weightedPence), maxThisPence);
    allocatedPence += sharePence;
    budgets.set(adSet.id, sharePence / 100);
  });

  return budgets;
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

      await supabase
        .from('ads')
        .update({
          creative_format: creativeFormat,
          creative_variant_key: creativeVariantKey,
          utm_content_key: utmContentKey,
        })
        .eq('id', ad.id);
    }
  }
}

export async function publishCampaign(
  campaignId: string,
): Promise<{ success?: boolean; error?: string }> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();

  // Track every Meta object id we successfully create so we can roll back.
  const createdMetaObjects: string[] = [];
  const activatedMetaObjects: string[] = [];

  // ── 1. Fetch campaign ─────────────────────────────────────────────────────

  const { data: campaign, error: campaignError } = await supabase
    .from('meta_campaigns')
    .select(
      'id, account_id, meta_campaign_id, name, objective, special_ad_category, budget_type, budget_amount, geo_radius_miles, audience_mode, resolved_interests, campaign_kind, source_snapshot, start_date, end_date, destination_url, delivery_schedule',
    )
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .single<CampaignRow>();

  if (campaignError || !campaign) {
    return { error: campaignError?.message ?? 'Campaign not found.' };
  }

  // Helper: persist publish_error to DB. Best-effort — swallow any DB error.
  const setPublishError = async (message: string) => {
    try {
      await supabase
        .from('meta_campaigns')
        .update({ publish_error: message })
        .eq('id', campaignId);
    } catch {
      // Swallow — we're already in an error path.
    }
  };

  // ── 2. Fetch ad account (access token + account id) ──────────────────────

  const { data: adAccount } = await supabase
    .from('meta_ad_accounts')
    .select('meta_account_id, meta_pixel_id, conversion_event_name, conversion_optimisation_enabled, timezone')
    .eq('account_id', accountId)
    .single<PublishAdAccountRow>();

  let accessToken: string | null = null;
  if (adAccount) {
    try {
      ({ accessToken } = await getMetaAdAccountTokens(supabase, accountId));
    } catch (tokenError) {
      return { error: tokenError instanceof Error ? tokenError.message : 'Could not load the Meta Ads token.' };
    }
  }

  if (!adAccount || !accessToken) {
    return { error: 'Meta Ads account not connected. Please reconnect in Connections.' };
  }

  const { meta_account_id: adAccountId } = adAccount;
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

  const { data: tokenRow } = await supabase
    .from('meta_ad_accounts')
    .select('token_expires_at')
    .eq('account_id', accountId)
    .single<{ token_expires_at: string | null }>();

  if (tokenRow?.token_expires_at && new Date(tokenRow.token_expires_at) < new Date()) {
    return {
      error:
        'Your Meta Ads token has expired. Please reconnect your Meta Ads account in Connections.',
    };
  }

  // ── 4. Facebook page connection ───────────────────────────────────────────

  const { data: fbConnection } = await supabase
    .from('social_connections')
    .select('metadata')
    .eq('account_id', accountId)
    .eq('provider', 'facebook')
    .single<{ metadata: { pageId?: string } | null }>();

  const pageId = fbConnection?.metadata?.pageId;
  if (!pageId) {
    return { error: 'Facebook Page not connected. Please connect Facebook in Connections.' };
  }

  const { data: postingDefaults } = await supabase
    .from('posting_defaults')
    .select('venue_location, venue_latitude, venue_longitude')
    .eq('account_id', accountId)
    .maybeSingle<PostingDefaultsRow>();

  // ── 5. Fetch ad_sets with nested ads ──────────────────────────────────────

  // Returns an array of ad_sets for this campaign.
  // We cast via `unknown` to safely handle the array result Supabase returns.
  const adSetsResult = await supabase
    .from('ad_sets')
    .select(
      'id, meta_adset_id, name, targeting, optimisation_goal, bid_strategy, budget_amount, phase_start, phase_end, adset_media_asset_id, ads_stop_time, ads_start_time, service_key, decision_stage, budget_weight, ads(id, meta_ad_id, meta_creative_id, name, headline, primary_text, description, cta, media_asset_id, angle, creative_format, creative_variant_key, utm_content_key)',
    )
    .eq('campaign_id', campaignId);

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
      await supabase
        .from('meta_campaigns')
        .update({ source_snapshot: trackedSourceSnapshot })
        .eq('id', campaignId);
    } catch (error) {
      // A sign-in redirect goes through without being saved as the publish error.
      unstable_rethrow(error);
      const message = error instanceof Error ? error.message : 'Failed to create central campaign click links.';
      await setPublishError(message);
      return { error: message };
    }
  }

  const preflightError =
    validatePublishPreflight(campaign, adSets) ??
    validateBookingConversionPreflight(campaign, adAccount, conversionSetup) ??
    validateDeliverySchedulePreflight(campaign, adAccount);
  if (preflightError) {
    await setPublishError(preflightError);
    return { error: preflightError };
  }

  const baseLinkUrl = campaign.destination_url as string;

  // The preflight has validated any stored schedule, so this is either a valid schedule or
  // null. Null keeps ad set creation exactly as it was: no schedule field and no read-back.
  const deliverySchedule = isDeliverySchedule(campaign.delivery_schedule)
    ? normaliseDeliverySchedule(campaign.delivery_schedule)
    : null;
  const metaAdSetSchedule = deliverySchedule ? toMetaAdSetSchedule(deliverySchedule) : null;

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
        await setPublishError(capResult.error);
        return { error: capResult.error };
      }
      for (const cap of capResult.caps) {
        adSetSpendCaps.set(cap.adSetRef, { minBudget: cap.minBudget, maxBudget: cap.maxBudget });
      }
    }

    // ── 6. Create Meta campaign (or resume if already created) ────────────────

    let metaCampaignId: string;

    if (campaign.meta_campaign_id) {
      // Resuming after partial failure — reuse existing Meta campaign.
      metaCampaignId = campaign.meta_campaign_id;
    } else {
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
      await supabase
        .from('meta_campaigns')
        .update({ meta_campaign_id: metaCampaignId, objective: publishObjective })
        .eq('id', campaignId);
    }

    // ── 7. Process each ad set ────────────────────────────────────────────────

    let successfulAdSets = 0; // Fix D5: track how many ad sets were successfully created
    // CBO campaigns skip per-ad-set allocation entirely and send no daily/lifetime budget
    // on each ad set (usesCampaignBudget is hoisted above the spend-cap computation).
    const adSetBudgets = usesCampaignBudget
      ? new Map<string, number>()
      : allocateAdSetBudgets(campaign, adSets);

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

        await supabase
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
          .eq('id', adSet.id);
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
          metaAdIdsToActivate.add(ad.meta_ad_id);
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
            const { data: assetRow } = await supabase
              .from('media_assets')
              .select('storage_path')
              .eq('id', effectiveAssetId)
              .eq('account_id', accountId)
              .single<{ storage_path: string }>();

            if (!assetRow?.storage_path) {
              throw new Error(`Creative asset is missing for ad "${ad.name}".`);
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
              throw new Error(`Could not prepare creative asset for ad "${ad.name}".`);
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

            await supabase
              .from('ads')
              .update({ meta_creative_id: creativeId })
              .eq('id', ad.id);
          }

          // Create the ad itself.
          const metaAd = await createMetaAd({
            accessToken,
            adAccountId,
            name: ad.name,
            adsetId: metaAdSetId,
            creativeId,
            status: 'ACTIVE',
          });

          createdMetaObjects.push(metaAd.id);

          await supabase
            .from('ads')
            .update({ meta_ad_id: metaAd.id, status: 'ACTIVE', meta_status: 'ACTIVE' })
            .eq('id', ad.id);

          metaAdIdsToActivate.add(metaAd.id);
        } catch (adError) {
          console.error(`[publishCampaign] Failed to create ad "${ad.name}":`, adError);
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
      await setPublishError(noAdSetsMsg);
      return { error: 'No ad sets published' };
    }

    // ── 9. Activate Meta objects ──────────────────────────────────────────────

    // Campaign/ad sets are created paused while the object tree is incomplete.
    // Only switch delivery on after all required ads exist.
    for (const metaAdId of metaAdIdsToActivate) {
      await setMetaObjectStatus(metaAdId, accessToken, 'ACTIVE');
      activatedMetaObjects.push(metaAdId);
    }

    for (const metaAdSetId of metaAdSetIdsToActivate) {
      await setMetaObjectStatus(metaAdSetId, accessToken, 'ACTIVE');
      activatedMetaObjects.push(metaAdSetId);
    }

    await setMetaObjectStatus(metaCampaignId, accessToken, 'ACTIVE');
    activatedMetaObjects.push(metaCampaignId);

    // ── 10. Mark campaign ACTIVE ──────────────────────────────────────────────

    await supabase
      .from('meta_campaigns')
      .update({ status: 'ACTIVE', meta_status: 'ACTIVE', publish_error: null })
      .eq('id', campaignId);

    await logPublishAuditEvent({
      accountId,
      operationType: 'publish_success',
      resourceType: 'content_item',
      resourceId: campaignId,
      details: { campaignKind: campaign.campaign_kind, metaCampaignId },
    });

    revalidatePath('/campaigns');
    revalidatePath(`/campaigns/${campaignId}`);

    return { success: true };
  } catch (err) {
    console.error('[publishCampaign] Publish failed:', getRawErrorMessage(err));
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
      console.error('[publishCampaign] Failed to write publish_failure audit event:', auditErr);
    }

    // Write the error to DB so the detail page can surface it.
    await setPublishError(message);

    // Best-effort rollback: pause all created Meta objects.
    for (const metaObjectId of Array.from(new Set([...activatedMetaObjects, ...createdMetaObjects]))) {
      try {
        await pauseMetaObject(metaObjectId, accessToken);
      } catch (rollbackErr) {
        // Ignore rollback errors — continue trying remaining objects.
        console.error(`[publishCampaign] Rollback failed for ${metaObjectId}:`, rollbackErr);
      }
    }

    // Reset campaign status to DRAFT — swallow any update error.
    try {
      await supabase
        .from('meta_campaigns')
        .update({ status: 'DRAFT', meta_status: null })
        .eq('id', campaignId);
    } catch (updateErr) {
      console.error('[publishCampaign] Failed to reset campaign status after error:', updateErr);
    }

    return { error: message }; // Fix D7: already mapped to user-friendly text
  }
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
 * Pauses a live campaign by calling the Meta API and updating local status.
 */
export async function pauseCampaign(
  campaignId: string,
): Promise<{ success?: boolean; error?: string }> {
  // Deliberately NOT gated on the paidAds switch: Meta keeps serving a live
  // campaign whatever this app shows, so a brand must always be able to stop
  // spend, even after its paid-ads switch is turned off.
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  // 1. Fetch campaign — verify ownership and get meta_campaign_id.
  const { data: campaign, error: campaignError } = await supabase
    .from('meta_campaigns')
    .select('meta_campaign_id, account_id')
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .single<{ meta_campaign_id: string | null; account_id: string }>();

  if (campaignError || !campaign) {
    return { error: campaignError?.message ?? 'Campaign not found.' };
  }

  if (!campaign.meta_campaign_id) {
    return { error: 'Campaign has not been published to Meta yet.' };
  }

  // 2. Fetch access token.
  let pauseAccessToken: string | null;
  try {
    ({ accessToken: pauseAccessToken } = await getMetaAdAccountTokens(supabase, accountId));
  } catch (tokenError) {
    return { error: tokenError instanceof Error ? tokenError.message : 'Could not load the Meta Ads token.' };
  }

  if (!pauseAccessToken) {
    return { error: 'Meta Ads account not connected. Please reconnect in Connections.' };
  }

  // 3. Pause via Meta API.
  try {
    await pauseMetaObject(campaign.meta_campaign_id, pauseAccessToken);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to pause campaign on Meta.';
    return { error: message };
  }

  // 4. Update local status.
  await supabase
    .from('meta_campaigns')
    .update({ status: 'PAUSED', meta_status: 'PAUSED' })
    .eq('id', campaignId);

  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${campaignId}`);

  return { success: true };
}

export async function syncCampaignPerformance(
  campaignId: string,
): Promise<{ success: true } | { error: string }> {
  try {
    const { accountId } = await requireFeatureContext('paidAds');
    await syncMetaCampaignPerformance(campaignId, { accountId });
    revalidatePath(`/campaigns/${campaignId}`);
    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
