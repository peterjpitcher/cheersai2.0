'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { z } from 'zod';

import { actionFailure } from '@/lib/actions/result';
import { requireFeatureContext } from '@/lib/auth/features';
import { bookingRate, costPerBooking, linkCpc, linkCtr, londonDay } from '@/lib/campaigns/figures';
import { loadCampaignBookingStats } from '@/lib/campaigns/booking-stats';
import { readCapped } from '@/lib/analytics/read-capped';
import { OwnerError, ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { mustReadAll } from '@/lib/supabase/read';
import { refusePaidAction } from '@/lib/campaigns/guards';
import { removeCampaign } from '@/lib/campaigns/remove-campaign';
import type { SpendTerms } from '@/lib/campaigns/spend';
import { publishCampaign } from '@/app/(app)/campaigns/[id]/actions';
import { featureFlags } from '@/env';
import { MEDIA_BUCKET } from '@/lib/constants';
import { assertCampaignMediaBelongsToBrand } from '@/lib/campaigns/media-ownership';
import { calculateFoodBookingPhases } from '@/lib/campaigns/food-booking-phases';
import { withNormalisedBudgetWeights } from '@/lib/campaigns/food-budget-weighting';
import type { CampaignPhase } from '@/lib/campaigns/phases';
import { applyFirstPartyBookingCount, withoutTrackedBookings, buildCampaignDashboard, type CampaignDashboardModel } from '@/lib/campaigns/dashboard';
import {
  EMPTY_EVENT_BOOKING_INSIGHTS,
  fetchEventBookingInsights,
  formatEventBookingInsightsForCampaignPrompt,
} from '@/lib/campaigns/event-booking-insights';
import {
  EMPTY_FOOD_BOOKING_INSIGHTS,
  fetchFoodBookingInsights,
} from '@/lib/campaigns/food-booking-insights';
import { generateCampaign } from '@/lib/campaigns/generate';
import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import {
  describeOffScheduleCopyProblem,
  findOffScheduleCopy,
  normaliseDeliverySchedule,
  validateDeliverySchedule,
} from '@/lib/campaigns/delivery-schedule';
import { applyDeterministicCampaignNames } from '@/lib/campaigns/naming';
import {
  buildAdUtmContentKey,
  buildCreativeVariantKey,
  normaliseCreativeFormat,
  uniqueAdUtmContentKey,
} from '@/lib/campaigns/ad-attribution';
import { resolveAdLinkUrl } from '@/lib/campaigns/ad-link';
import {
  buildAudienceStrategy,
  buildCampaignQualitySnapshot,
} from '@/lib/campaigns/quality-score';
import {
  collectManagementMetaAdVariants,
  collectManagementMetaAdVariantsFromPayload,
  ensureManagementMetaAdVariantLinks,
} from '@/lib/campaigns/management-tracking';
import { buildEventMediaPlan } from '@/lib/campaigns/media-plan';
import {
  calculateEvergreenPhases,
  calculateInclusiveDurationDays,
  calculatePhases,
} from '@/lib/campaigns/phases';
import {
  buildConversionReadiness,
  type ConversionReadiness,
} from '@/lib/campaigns/conversion-readiness';
import {
  normaliseAudienceKeywords,
  normaliseResolvedInterests,
  resolveMetaInterestsForKeywords,
} from '@/lib/campaigns/interest-targeting';
import {
  MetaApiError,
  createMetaAd,
  createMetaAdCreative,
  searchMetaInterests,
  setMetaObjectStatus,
  uploadMetaImage,
} from '@/lib/meta/marketing';
import {
  createManagementMetaAdsLink,
  ManagementApiError,
  type ManagementMetaAdsLink,
} from '@/lib/management-app/client';
import { getManagementConnectionConfig } from '@/lib/management-app/data';
import { isSchemaMissingError } from '@/lib/supabase/errors';
import { runMetaCampaignOptimisation, type OptimisationCampaignRow } from '@/lib/campaigns/optimisation';
import { syncMetaCampaignPerformance } from '@/lib/campaigns/performance-sync';
import { logOptimisationAuditEvent, logOptimisationAuditEventBestEffort } from '@/lib/campaigns/optimisation-audit';
import { findRewriteCopyProblems } from '@/lib/campaigns/rewrite-copy';
import { logPublishAuditEvent } from '@/lib/publishing/audit';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import type {
  AiCampaignPayload,
  BudgetType,
  Campaign,
  CampaignPerformanceMetrics,
  CampaignObjective,
  CampaignStatus,
  SpecialAdCategory,
  AdSet,
  AdSetStatus,
  Ad,
  AdStatus,
  CtaType,
  DeliverySchedule,
  PaidCampaignKind,
  GeoRadiusMiles,
  AudienceMode,
  ResolvedMetaInterest,
  OptimisationActionSummary,
  FoodAdWindow,
  FoodBookingBrief,
  FoodServiceHours,
  FoodServiceKey,
  RunDay,
} from '@/types/campaigns';

const logger = createLogger('campaigns');

/** Log the detail and return words the owner can read. */
function refusal(context: string, error: unknown, fallback: string): { error: string } {
  return { error: actionFailure(error, context, fallback).error };
}

/** The reason Meta gave in words meant for people, or a plain sentence. */
function metaRefusal(error: unknown, fallback: string): string {
  if (error instanceof MetaApiError && error.userMessage) return error.userMessage;
  return ownerMessage(error, fallback);
}

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

interface GenerateCampaignInput {
  campaignKind: PaidCampaignKind;
  promotionName: string;
  problemBrief: string;
  destinationUrl: string;
  geoRadiusMiles: GeoRadiusMiles;
  audienceMode: AudienceMode;
  budgetAmount: number;
  budgetType: BudgetType;
  startDate: string;
  endDate: string;
  adsStopTime?: string;
  sourceType?: string | null;
  sourceId?: string | null;
  sourceSnapshot?: Record<string, unknown> | null;
  // Evergreen only: the days and hours the ad set may deliver. Null or absent: no schedule.
  deliverySchedule?: DeliverySchedule | null;
}

interface SaveCampaignMeta {
  campaignKind: PaidCampaignKind;
  promotionName: string;
  budgetAmount: number;
  budgetType: BudgetType;
  geoRadiusMiles: GeoRadiusMiles;
  audienceMode: AudienceMode;
  audienceInterestKeywords?: string[];
  resolvedInterests?: ResolvedMetaInterest[];
  startDate: string;
  endDate: string;
  adsStopTime?: string;
  problemBrief: string;
  destinationUrl: string;
  sourceType?: string | null;
  sourceId?: string | null;
  sourceSnapshot?: Record<string, unknown> | null;
  // Evergreen only: the days and hours the ad set may deliver. Null or absent: no schedule.
  deliverySchedule?: DeliverySchedule | null;
}

interface GenerateCampaignSuccess {
  payload: AiCampaignPayload;
  destinationUrl: string;
  sourceSnapshot: Record<string, unknown>;
  audienceInterestKeywords: string[];
  resolvedInterests: ResolvedMetaInterest[];
  interestResolutionWarning: string | null;
}

interface PaidDestinationResolution {
  destinationUrl: string;
  sourceSnapshot: Record<string, unknown>;
}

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

type ConversionOptimisationConfig = ConversionReadiness;
type CampaignEffectivenessConfig = ConversionReadiness & { capiReady: boolean };

interface ConversionRuleResult {
  payload: AiCampaignPayload;
  bookingOptimised: boolean;
}

// meta_campaigns(*) rather than a column list so the dashboard keeps working whether or not the
// controlled_test migration (20260922160000) has been applied yet.
const OPTIMISATION_ACTION_SELECT =
  'id, run_id, campaign_id, adset_id, ad_id, action_type, reason, status, severity, error, metrics_snapshot, recommendation_payload, replacement_ad_id, applied_at, created_at, meta_campaigns(*), ad_sets(name), ads:ads!meta_optimisation_actions_ad_id_fkey(name), replacement:ads!meta_optimisation_actions_replacement_ad_id_fkey(status)';
const LEGACY_OPTIMISATION_ACTION_SELECT =
  'id, run_id, campaign_id, adset_id, ad_id, action_type, reason, status, error, metrics_snapshot, applied_at, created_at, meta_campaigns(name,status,meta_status,end_date,archived_at), ad_sets(name), ads:ads!meta_optimisation_actions_ad_id_fkey(name)';

function validateGeoRadiusMiles(value: number): GeoRadiusMiles {
  if ((VALID_GEO_RADII as readonly number[]).includes(value)) {
    return value as GeoRadiusMiles;
  }

  throw new OwnerError('Choose a valid local targeting radius.');
}

function validateAudienceMode(value: string | null | undefined): AudienceMode {
  if ((VALID_AUDIENCE_MODES as readonly string[]).includes(value ?? '')) {
    return value as AudienceMode;
  }

  throw new OwnerError('Choose a valid audience mode.');
}

function buildConversionOptimisationConfig(row: {
  meta_pixel_id?: string | null;
  conversion_event_name?: string | null;
  conversion_optimisation_enabled?: boolean | null;
  conversions_api_access_token?: string | null;
} | null | undefined): CampaignEffectivenessConfig {
  const readiness = buildConversionReadiness(row);
  return {
    ...readiness,
    capiReady: Boolean(row?.conversions_api_access_token?.trim()),
  };
}

async function getConversionOptimisationConfig(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
): Promise<CampaignEffectivenessConfig> {
  const { data, error } = await supabase
    .from('meta_ad_accounts')
    .select('meta_pixel_id, conversion_event_name, conversion_optimisation_enabled')
    .eq('account_id', accountId)
    .maybeSingle<{
      meta_pixel_id: string | null;
      conversion_event_name: string | null;
      conversion_optimisation_enabled: boolean | null;
    }>();

  if (error) throw error;
  if (!data) return buildConversionOptimisationConfig(null);
  const { conversionsApiToken } = await getMetaAdAccountTokens(supabase, accountId);
  return buildConversionOptimisationConfig({ ...data, conversions_api_access_token: conversionsApiToken });
}

function applyCampaignEffectivenessMetadata(payload: AiCampaignPayload): AiCampaignPayload {
  return {
    ...payload,
    ad_sets: payload.ad_sets.map((adSet) => ({
      ...adSet,
      ads: adSet.ads.map((ad, index) => {
        const creativeFormat = normaliseCreativeFormat(ad.creative_format, index);
        const creativeVariantKey = ad.creative_variant_key?.trim() || buildCreativeVariantKey({
          campaignName: payload.campaign_name,
          adSetName: adSet.name,
          adName: ad.name,
          angle: ad.angle,
          creativeFormat,
        });
        const utmContentKey = ad.utm_content_key?.trim() || buildAdUtmContentKey({
          campaignName: payload.campaign_name,
          adSetName: adSet.name,
          adName: ad.name,
          angle: ad.angle,
          creativeFormat,
        });

        return {
          ...ad,
          creative_format: creativeFormat,
          creative_variant_key: creativeVariantKey,
          utm_content_key: utmContentKey,
        };
      }),
    })),
  };
}

function applyDeterministicPaidRules(
  payload: AiCampaignPayload,
  meta: {
    campaignKind: PaidCampaignKind;
    destinationUrl: string;
    sourceSnapshot?: Record<string, unknown> | null;
    conversionConfig: ConversionOptimisationConfig;
  },
): ConversionRuleResult {
  const bookingOptimised = shouldUseBookingOptimisation({
    campaignKind: meta.campaignKind,
    destinationUrl: meta.destinationUrl,
    sourceSnapshot: meta.sourceSnapshot,
    conversionConfig: meta.conversionConfig,
  });

  return {
    bookingOptimised,
    payload: {
      ...payload,
      objective: bookingOptimised ? 'OUTCOME_SALES' : 'OUTCOME_TRAFFIC',
      ad_sets: payload.ad_sets.map((adSet) => ({
        ...adSet,
        optimisation_goal: bookingOptimised ? 'OFFSITE_CONVERSIONS' : 'LINK_CLICKS',
        ads: adSet.ads.map((ad) => ({
          ...ad,
          cta: meta.campaignKind === 'event' ? 'BOOK_NOW' : ad.cta,
        })),
      })),
    },
  };
}

function shouldUseBookingOptimisation(args: {
  campaignKind: PaidCampaignKind;
  destinationUrl: string;
  sourceSnapshot?: Record<string, unknown> | null;
  conversionConfig: ConversionOptimisationConfig;
}): boolean {
  return Boolean(
    args.conversionConfig.ready &&
      isTrackableBookingDestination(args.campaignKind, args.destinationUrl, args.sourceSnapshot),
  );
}

function isTrackableBookingDestination(
  campaignKind: PaidCampaignKind,
  destinationUrl: string,
  sourceSnapshot?: Record<string, unknown> | null,
): boolean {
  if (campaignKind === 'event') return true;
  if (typeof sourceSnapshot?.shortCode === 'string' && sourceSnapshot.shortCode.trim()) return true;

  const candidateUrls = [
    destinationUrl,
    sourceSnapshot?.originalDestinationUrl,
    sourceSnapshot?.utmDestinationUrl,
    sourceSnapshot?.paidCtaUrl,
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

function buildConversionSourceSnapshot(args: {
  sourceSnapshot: Record<string, unknown>;
  bookingOptimised: boolean;
  conversionConfig: ConversionOptimisationConfig;
}): Record<string, unknown> {
  return {
    ...args.sourceSnapshot,
    bookingConversionOptimised: args.bookingOptimised,
    bookingConversionReady: args.conversionConfig.ready,
    bookingConversionIssues: args.conversionConfig.issues,
    conversionEventName: args.conversionConfig.eventName,
    metaPixelId: args.bookingOptimised ? args.conversionConfig.pixelId : null,
  };
}

async function getEventBookingInsightsForGeneration(
  accountId: string,
  supabase: ReturnType<typeof createServiceSupabaseClient>,
) {
  try {
    return await fetchEventBookingInsights(accountId, { supabase });
  } catch (error) {
    logger.error('failed to load event booking insights for generation', toLoggableError(error));
    return EMPTY_EVENT_BOOKING_INSIGHTS;
  }
}

function validateDestinationUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new OwnerError('Enter a valid paid CTA URL before generating the campaign.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new OwnerError('Paid CTA URL must use http or https.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'example.com' || hostname === 'www.example.com') {
    throw new OwnerError('Paid CTA URL cannot be the example.com placeholder.');
  }

  return parsed.toString();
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

function validatePaidDestinationAttribution(
  destinationUrl: string,
  sourceSnapshot?: Record<string, unknown> | null,
): void {
  let parsed: URL;
  try {
    parsed = new URL(destinationUrl);
  } catch {
    throw new OwnerError('Enter a valid paid CTA URL before generating the campaign.');
  }

  if (isTrustedShortLink(parsed)) return;
  if (isAnchorUrlWithAttribution(parsed)) return;
  if (sourceSnapshotHasPaidAttribution(sourceSnapshot)) return;

  throw new OwnerError('Paid CTA URL must be a trusted Meta short link or an Anchor URL with campaign attribution.');
}

/**
 * Server-side guard for an evergreen delivery schedule, shared by generate and save. The
 * client runs the same rules, but server action input is untrusted. No schedule passes.
 */
function assertValidDeliverySchedule(input: {
  campaignKind: PaidCampaignKind;
  budgetType: BudgetType;
  startDate: string;
  endDate: string;
  deliverySchedule?: DeliverySchedule | null;
}): void {
  const scheduleError = validateDeliverySchedule(input.deliverySchedule ?? null, {
    campaignKind: input.campaignKind,
    budgetType: input.budgetType,
    startDate: input.startDate,
    endDate: input.endDate,
  });
  if (scheduleError) {
    throw new OwnerError(scheduleError);
  }
}

function validatePaidCampaignMeta(meta: SaveCampaignMeta): void {
  const destinationUrl = validateDestinationUrl(meta.destinationUrl);
  validatePaidDestinationAttribution(destinationUrl, meta.sourceSnapshot);
  validateGeoRadiusMiles(meta.geoRadiusMiles);
  const audienceMode = validateAudienceMode(meta.audienceMode);

  if (meta.budgetAmount <= 0) {
    throw new OwnerError('Budget must be greater than 0.');
  }

  assertValidDeliverySchedule(meta);

  if (audienceMode === 'local_interests' && normaliseResolvedInterests(meta.resolvedInterests ?? []).length === 0) {
    throw new OwnerError('No Meta interests were resolved. Switch Audience to Local only and regenerate before publishing.');
  }

  if (meta.campaignKind === 'event') {
    if (!meta.adsStopTime) {
      throw new OwnerError('Event campaigns require an ads stop time.');
    }
    calculatePhases(meta.startDate, meta.endDate, meta.adsStopTime);
    return;
  }

  calculateInclusiveDurationDays(meta.startDate, meta.endDate);
  calculateEvergreenPhases(meta.startDate, meta.endDate);
}

async function resolvePaidDestination(input: GenerateCampaignInput): Promise<PaidDestinationResolution> {
  validateDestinationUrl(input.destinationUrl);
  validateGeoRadiusMiles(input.geoRadiusMiles);
  validateAudienceMode(input.audienceMode);

  if (input.budgetAmount <= 0) {
    throw new OwnerError('Budget must be greater than 0.');
  }

  if (input.campaignKind === 'event') {
    if (!input.adsStopTime) {
      throw new OwnerError('Event campaigns require an ads stop time.');
    }

    const destinationUrl = validateDestinationUrl(input.destinationUrl);
    validatePaidDestinationAttribution(destinationUrl, input.sourceSnapshot);

    return {
      destinationUrl,
      sourceSnapshot: {
        ...(input.sourceSnapshot ?? {}),
        campaignKind: 'event',
        sourceType: input.sourceType ?? 'management_event',
        sourceId: input.sourceId ?? null,
        paidCtaUrl: destinationUrl,
        geoRadiusMiles: input.geoRadiusMiles,
        audienceMode: input.audienceMode,
      },
    };
  }

  calculateEvergreenPhases(input.startDate, input.endDate);

  const config = await getManagementConnectionConfig();
  let link: ManagementMetaAdsLink;

  try {
    link = await createManagementMetaAdsLink(config, {
      destinationUrl: input.destinationUrl,
      campaignName: input.promotionName,
      metadata: {
        campaign_kind: 'evergreen',
        source_type: input.sourceType ?? 'custom_promotion',
        source_id: input.sourceId ?? null,
        geo_radius_miles: input.geoRadiusMiles,
        audience_mode: input.audienceMode,
      },
    });
  } catch (error) {
    throw mapPaidLinkError(error);
  }

  return {
    destinationUrl: validateDestinationUrl(link.shortUrl),
    sourceSnapshot: {
      ...(input.sourceSnapshot ?? {}),
      campaignKind: 'evergreen',
      sourceType: input.sourceType ?? 'custom_promotion',
      sourceId: input.sourceId ?? null,
      originalDestinationUrl: input.destinationUrl,
      paidCtaUrl: link.shortUrl,
      utmDestinationUrl: link.utmDestinationUrl,
      shortCode: link.shortCode,
      reusedShortLink: link.alreadyExists,
      geoRadiusMiles: input.geoRadiusMiles,
      audienceMode: input.audienceMode,
    },
  };
}

function buildInterestResolutionWarning(args: {
  audienceMode: AudienceMode;
  keywords: string[];
  resolvedInterests: ResolvedMetaInterest[];
  hadLookupError: boolean;
}): string | null {
  if (args.audienceMode !== 'local_interests') return null;
  if (args.resolvedInterests.length > 0) return null;

  if (args.keywords.length === 0) {
    return 'No audience keywords were generated. Switch Audience to Local only and regenerate before publishing.';
  }

  if (args.hadLookupError) {
    return 'Meta interest lookup failed. Switch Audience to Local only and regenerate before publishing.';
  }

  return 'No Meta interests matched the generated audience keywords. Switch Audience to Local only and regenerate before publishing.';
}

function mapPaidLinkError(error: unknown): Error {
  if (isSchemaMissingError(error)) {
    return new OwnerError('Management connection schema is missing. Run the latest Supabase migrations, then configure it in Settings.');
  }

  if (error instanceof ManagementApiError) {
    if (error.code === 'UNAUTHORIZED') {
      return new OwnerError('Management API rejected the stored credentials. Check the management app connection in Settings.');
    }
    if (error.code === 'FORBIDDEN') {
      return new OwnerError('Management API key is missing read:events/read:menu permissions required for paid Meta links.');
    }
    if (error.code === 'NETWORK') {
      return new OwnerError('Management API is unreachable, so the paid Meta short link could not be created.');
    }
    return new Error(error.message);
  }

  return error instanceof Error ? error : new Error('Failed to create paid Meta short link.');
}

// ---------------------------------------------------------------------------
// generateCampaignAction
// ---------------------------------------------------------------------------

/**
 * Generates an AI campaign payload for the authenticated account.
 * Checks that the Meta Ads account is connected and setup is complete before
 * calling OpenAI. Returns { error } if the account is not ready.
 */
export async function generateCampaignAction(
  input: GenerateCampaignInput,
): Promise<GenerateCampaignSuccess | { error: string }> {
  const ctx = await requireFeatureContext('paidAds');
  const held = await refusePaidAction(ctx, { capability: 'create' });
  if (held) return { error: held };
  const { accountId } = ctx;
  const supabase = createServiceSupabaseClient();

  // 1. Verify Meta Ads account is connected and setup_complete
  const { data: adAccountRow, error: adAccountReadError } = await supabase
    .from('meta_ad_accounts')
    .select('setup_complete, meta_account_id, meta_pixel_id, conversion_event_name, conversion_optimisation_enabled')
    .eq('account_id', accountId)
    .maybeSingle<{
      setup_complete: boolean;
      meta_account_id: string;
      meta_pixel_id?: string | null;
      conversion_event_name?: string | null;
      conversion_optimisation_enabled?: boolean | null;
    }>();

  if (adAccountReadError) {
    return refusal('read the ad account', adAccountReadError, 'Your Meta Ads account could not be checked. Please try again.');
  }

  let adAccount: (NonNullable<typeof adAccountRow> & {
    access_token: string | null;
    conversions_api_access_token: string | null;
  }) | null = null;
  if (adAccountRow?.setup_complete) {
    try {
      const tokens = await getMetaAdAccountTokens(supabase, accountId);
      adAccount = {
        ...adAccountRow,
        access_token: tokens.accessToken,
        conversions_api_access_token: tokens.conversionsApiToken,
      };
    } catch (tokenError) {
      return refusal('load the Meta Ads token', tokenError, 'Your Meta Ads sign-in could not be loaded. Reconnect it in Connections.');
    }
  }

  if (!adAccount?.setup_complete) {
    return {
      error:
        'Meta Ads account not connected. Please complete the Meta Ads setup in Connections before generating a campaign.',
    };
  }

  // 2. Fetch venue name from the accounts table for AI context
  const { data: accountRow, error: accountError } = await supabase
    .from('accounts')
    .select('display_name')
    .eq('id', accountId)
    .single<{ display_name: string | null }>();

  const { data: postingDefaults, error: defaultsError } = await supabase
    .from('posting_defaults')
    .select('venue_location')
    .eq('account_id', accountId)
    .maybeSingle<{ venue_location: string | null }>();

  if (accountError || defaultsError) {
    return refusal('read the venue details', accountError ?? defaultsError, 'Your venue details could not be loaded. Please try again.');
  }

  const venueName = accountRow?.display_name?.trim() || 'our venue';
  const venueLocation = postingDefaults?.venue_location?.trim() || 'Configured local venue';

  try {
    // Before anything external: a bad schedule must not create a short link or reach OpenAI.
    assertValidDeliverySchedule(input);
    const destination = await resolvePaidDestination(input);
    const audienceMode = validateAudienceMode(input.audienceMode);
    const mediaPlan = input.campaignKind === 'event'
      ? buildEventMediaPlan({
          startDate: input.startDate,
          eventDate: input.endDate,
          adsStopTime: input.adsStopTime ?? '',
          budgetAmount: input.budgetAmount,
          budgetType: input.budgetType,
        })
      : null;
    const phases = mediaPlan?.executionPhases ?? calculateEvergreenPhases(input.startDate, input.endDate);

    const eventBookingInsights = input.campaignKind === 'event'
      ? await getEventBookingInsightsForGeneration(accountId, supabase)
      : EMPTY_EVENT_BOOKING_INSIGHTS;

    const rawPayload = await generateCampaign({
      usageAccountId: accountId,
      campaignKind: input.campaignKind,
      promotionName: input.promotionName,
      problemBrief: input.problemBrief,
      destinationUrl: destination.destinationUrl,
      sourceSnapshot: destination.sourceSnapshot,
      venueName,
      venueLocation,
      budgetAmount: input.budgetAmount,
      budgetType: input.budgetType,
      phases,
      mediaPlan,
      eventBookingInsights: input.campaignKind === 'event'
        ? formatEventBookingInsightsForCampaignPrompt(eventBookingInsights)
        : null,
      deliverySchedule: input.deliverySchedule
        ? normaliseDeliverySchedule(input.deliverySchedule)
        : null,
    });
    const conversionConfig = buildConversionOptimisationConfig(adAccount);
    const ruledPayload = applyDeterministicPaidRules(rawPayload, {
      campaignKind: input.campaignKind,
      destinationUrl: destination.destinationUrl,
      sourceSnapshot: destination.sourceSnapshot,
      conversionConfig,
    });

    const interestResolution = audienceMode === 'local_interests' && adAccount.access_token
      ? await resolveMetaInterestsForKeywords(
          adAccount.access_token,
          normaliseAudienceKeywords(rawPayload.audience_keywords),
          searchMetaInterests,
        )
      : {
          keywords: normaliseAudienceKeywords(rawPayload.audience_keywords),
          resolvedInterests: [],
          unresolvedKeywords: [],
          hadLookupError: audienceMode === 'local_interests' && !adAccount.access_token,
        };
    const interestResolutionWarning = buildInterestResolutionWarning({
      audienceMode,
      keywords: interestResolution.keywords,
      resolvedInterests: interestResolution.resolvedInterests,
      hadLookupError: interestResolution.hadLookupError,
    });
    const payload = applyCampaignEffectivenessMetadata(applyDeterministicCampaignNames({
      ...ruledPayload.payload,
      media_plan: mediaPlan ?? ruledPayload.payload.media_plan,
      ad_sets: ruledPayload.payload.ad_sets.map((as, i) =>
        input.campaignKind === 'event' && i === ruledPayload.payload.ad_sets.length - 1
          ? { ...as, ads_stop_time: input.adsStopTime }
          : as,
      ),
    }, {
      audienceMode,
      geoRadiusMiles: input.geoRadiusMiles,
      resolvedInterests: interestResolution.resolvedInterests,
    }));
    const sourceSnapshot = {
      ...buildConversionSourceSnapshot({
        sourceSnapshot: destination.sourceSnapshot,
        bookingOptimised: ruledPayload.bookingOptimised,
        conversionConfig,
      }),
      audienceMode,
      audienceInterestKeywords: interestResolution.keywords,
      resolvedInterests: interestResolution.resolvedInterests,
      interestResolutionWarning,
      ...(mediaPlan ? { mediaPlan } : {}),
    };
    const trackedSourceSnapshot = await ensureManagementMetaAdVariantLinks({
      campaignKind: input.campaignKind,
      campaignName: payload.campaign_name,
      destinationUrl: destination.destinationUrl,
      sourceSnapshot,
      variants: collectManagementMetaAdVariantsFromPayload(payload),
    });

    return {
      payload,
      destinationUrl: destination.destinationUrl,
      sourceSnapshot: trackedSourceSnapshot,
      audienceInterestKeywords: interestResolution.keywords,
      resolvedInterests: interestResolution.resolvedInterests,
      interestResolutionWarning,
    };
  } catch (err) {
    return refusal('generate a campaign', err, 'The campaign could not be generated. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// saveCampaignDraft
// ---------------------------------------------------------------------------

/**
 * Best-effort cleanup of a partially-created campaign draft. ad_sets→meta_campaigns and
 * ads→ad_sets are ON DELETE CASCADE, so deleting the campaign row removes any ad_sets/ads
 * created before the failure — no orphaned partial DRAFT is left behind. Swallows delete
 * errors: we are already returning the original insert error to the caller.
 */
async function deletePartialCampaignDraft(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  campaignId: string,
): Promise<void> {
  try {
    await supabase.from('meta_campaigns').delete().eq('id', campaignId);
  } catch (cleanupErr) {
    logger.error('failed to clean up a partial draft', toLoggableError(cleanupErr), { campaignId });
  }
}

/**
 * Persists an AI-generated campaign payload as a DRAFT across the campaigns,
 * ad_sets and ads tables. Returns the new campaign's UUID, or { error } on failure.
 */
export async function saveCampaignDraft(
  payload: AiCampaignPayload,
  meta: SaveCampaignMeta,
): Promise<{ campaignId: string } | { error: string }> {
  const ctx = await requireFeatureContext('paidAds');
  const held = await refusePaidAction(ctx, { capability: 'create' });
  if (held) return { error: held };
  const { accountId } = ctx;
  const supabase = createServiceSupabaseClient();

  try {
    validatePaidCampaignMeta(meta);
    const deliverySchedule = meta.deliverySchedule
      ? normaliseDeliverySchedule(meta.deliverySchedule)
      : null;

    // Copy edited by hand on the review screen skips every generation check, so re-run the
    // one check a schedule adds: no ad may name a day the campaign never runs on. The other
    // generation checks deliberately stay generation-only.
    if (deliverySchedule) {
      const offScheduleCopy = findOffScheduleCopy(payload, deliverySchedule);
      if (offScheduleCopy.length > 0) {
        throw new OwnerError(describeOffScheduleCopyProblem(offScheduleCopy, deliverySchedule));
      }
    }

    // Insert campaign row
    const audienceMode = validateAudienceMode(meta.audienceMode);
    const audienceInterestKeywords = normaliseAudienceKeywords(meta.audienceInterestKeywords ?? []);
    const resolvedInterests = normaliseResolvedInterests(meta.resolvedInterests ?? []);
    const conversionConfig = await getConversionOptimisationConfig(supabase, accountId);
    const ruledPayload = applyDeterministicPaidRules(payload, {
      campaignKind: meta.campaignKind,
      destinationUrl: meta.destinationUrl,
      sourceSnapshot: meta.sourceSnapshot,
      conversionConfig,
    });
    const namedPayload = applyCampaignEffectivenessMetadata(applyDeterministicCampaignNames(ruledPayload.payload, {
      audienceMode,
      geoRadiusMiles: meta.geoRadiusMiles,
      resolvedInterests,
    }));
    const qualitySnapshot = buildCampaignQualitySnapshot({
      campaignKind: meta.campaignKind,
      destinationUrl: meta.destinationUrl,
      budgetAmount: meta.budgetAmount,
      budgetType: meta.budgetType,
      audienceMode,
      conversionReady: conversionConfig.ready,
      capiReady: conversionConfig.capiReady,
      adSets: namedPayload.ad_sets,
    });
    const audienceStrategy = buildAudienceStrategy({
      audienceMode,
      geoRadiusMiles: meta.geoRadiusMiles,
      resolvedInterestCount: resolvedInterests.length,
      campaignKind: meta.campaignKind,
      phases: namedPayload.ad_sets,
    });
    // Checked before the first write, so a refused save writes nothing.
    await assertCampaignMediaBelongsToBrand(supabase, accountId, namedPayload.ad_sets);

    const { data: campaignRow, error: campaignError } = await supabase
      .from('meta_campaigns')
      .insert({
        account_id: accountId,
        name: namedPayload.campaign_name,
        objective: namedPayload.objective,
        problem_brief: meta.problemBrief,
        ai_rationale: namedPayload.rationale,
        budget_type: meta.budgetType,
        budget_amount: meta.budgetAmount,
        geo_radius_miles: meta.geoRadiusMiles,
        audience_mode: audienceMode,
        audience_interest_keywords: audienceInterestKeywords,
        resolved_interests: resolvedInterests,
        start_date: meta.startDate,
        end_date: meta.endDate,
        status: 'DRAFT',
        special_ad_category: namedPayload.special_ad_category,
        campaign_kind: meta.campaignKind,
        source_type: meta.sourceType ?? null,
        source_id: meta.sourceId ?? null,
        destination_url: meta.destinationUrl,
        quality_score: qualitySnapshot.score,
        quality_status: qualitySnapshot.status,
        quality_issues: qualitySnapshot.issues,
        audience_strategy: audienceStrategy,
        source_snapshot: {
          ...buildConversionSourceSnapshot({
            sourceSnapshot: meta.sourceSnapshot ?? {},
            bookingOptimised: ruledPayload.bookingOptimised,
            conversionConfig,
          }),
          ...(namedPayload.media_plan ? { mediaPlan: namedPayload.media_plan } : {}),
          audienceMode,
          audienceInterestKeywords,
          resolvedInterests,
        },
        // Only sent when there is a schedule, so a campaign without one is saved with
        // exactly the fields it had before the column existed.
        ...(deliverySchedule ? { delivery_schedule: deliverySchedule } : {}),
      })
      .select('id')
      .single<{ id: string }>();

    if (campaignError) return refusal('save the campaign draft', campaignError, 'The campaign was not saved. Please try again.');
    if (!campaignRow) return { error: 'The campaign was not saved. Please try again.' };

    const campaignId = campaignRow.id;

    // Insert ad_sets and their ads
    for (const adSetInput of namedPayload.ad_sets) {
      const { data: adSetRow, error: adSetError } = await supabase
        .from('ad_sets')
        .insert({
          campaign_id: campaignId,
          name: adSetInput.name,
          phase_start: adSetInput.phase_start ?? null,
          phase_end: adSetInput.phase_end ?? null,
          targeting: adSetInput.targeting,
          placements: adSetInput.placements,
          optimisation_goal: adSetInput.optimisation_goal,
          bid_strategy: adSetInput.bid_strategy,
          adset_media_asset_id: adSetInput.adset_media_asset_id ?? null,
          adset_image_url: adSetInput.adset_image_url ?? null,
          ads_stop_time: adSetInput.ads_stop_time ?? null,
          status: 'DRAFT',
        })
        .select('id')
        .single<{ id: string }>();

      if (adSetError) {
        await deletePartialCampaignDraft(supabase, campaignId);
        return refusal('save an ad set', adSetError, 'The campaign was not saved. Please try again.');
      }
      if (!adSetRow) {
        await deletePartialCampaignDraft(supabase, campaignId);
        return { error: 'The campaign was not saved. Please try again.' };
      }

      const adSetId = adSetRow.id;

      for (const adInput of adSetInput.ads) {
        const { error: adError } = await supabase.from('ads').insert({
          adset_id: adSetId,
          name: adInput.name,
          headline: adInput.headline,
          primary_text: adInput.primary_text,
          description: adInput.description,
          cta: adInput.cta,
          creative_brief: adInput.creative_brief,
          angle: adInput.angle ?? null,
          creative_format: adInput.creative_format ?? null,
          creative_variant_key: adInput.creative_variant_key ?? null,
          utm_content_key: adInput.utm_content_key ?? null,
          media_asset_id: adInput.media_asset_id ?? null,
          status: 'DRAFT',
        });

        if (adError) {
          await deletePartialCampaignDraft(supabase, campaignId);
          return refusal('save an ad', adError, 'The campaign was not saved. Please try again.');
        }
      }
    }

    revalidatePath('/campaigns');
    return { campaignId };
  } catch (err) {
    return refusal('save the campaign draft', err, 'The campaign was not saved. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// saveAndPublishCampaign
// ---------------------------------------------------------------------------

/**
 * Saves a campaign draft then immediately publishes it to Meta Ads Manager.
 *
 * - Save failure: returns { error }, nothing written to the database.
 * - Save success, publish failure: returns { campaignId, publishError }. The draft is kept
 *   and publishCampaign has saved the reason on it.
 * - Both succeed: returns { campaignId }.
 *
 * Always go to /campaigns/[campaignId] unless { error } is returned.
 */
export async function saveAndPublishCampaign(
  payload: AiCampaignPayload,
  meta: SaveCampaignMeta,
  confirmed: SpendTerms,
): Promise<{ campaignId: string; publishError?: string } | { error: string }> {
  // saveCampaignDraft re-verifies auth via requireAuthContext internally.
  const saveResult = await saveCampaignDraft(payload, meta);

  if ('error' in saveResult) {
    return { error: saveResult.error };
  }

  const { campaignId } = saveResult;
  const published = await publishCampaign(campaignId, confirmed);

  return published.error ? { campaignId, publishError: published.error } : { campaignId };
}

// ---------------------------------------------------------------------------
// createFoodBookingCampaign
// ---------------------------------------------------------------------------

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

/** True only for a real YYYY-MM-DD calendar date (rejects malformed/overflow like 2026-13-45). */
function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const RUN_DAYS: readonly RunDay[] = [
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
];

const foodServiceHoursSchema = z.object({
  serviceKey: z.enum(['weekday_dinner', 'saturday_food', 'sunday_roast']),
  enabled: z.boolean(),
  days: z.array(z.enum(RUN_DAYS as [RunDay, ...RunDay[]])),
  startLocal: z.string().regex(HHMM_REGEX, 'Service start must be HH:MM.'),
  endLocal: z.string().regex(HHMM_REGEX, 'Service end must be HH:MM.'),
  lastOrdersLocal: z.string().regex(HHMM_REGEX, 'Last orders must be HH:MM.').optional(),
}) satisfies z.ZodType<FoodServiceHours>;

const foodBookingBriefSchema = z.object({
  services: z.array(foodServiceHoursSchema).min(1, 'Add at least one food service.'),
  bookingUrl: z.string().url('Enter a valid booking URL.'),
  serviceBookingUrls: z.object({
    weekday_dinner: z.string().url('Enter a valid weekday dinner booking URL.').optional(),
    saturday_food: z.string().url('Enter a valid Saturday food booking URL.').optional(),
    sunday_roast: z.string().url('Enter a valid Sunday roast booking URL.').optional(),
  }).optional(),
  foodHooks: z.array(z.string()),
  weeks: z.union([z.literal(1), z.literal(2), z.literal(4)]),
  dayWeighting: z.enum(['even', 'boost_quiet', 'manual']),
  manualDayWeights: z.record(z.enum(RUN_DAYS as [RunDay, ...RunDay[]]), z.number()).optional(),
}) satisfies z.ZodType<FoodBookingBrief>;

interface CreateFoodBookingCampaignInput {
  promotionName: string;
  problemBrief: string;
  brief: FoodBookingBrief;
  budgetAmount: number;
  budgetType: BudgetType;
  geoRadiusMiles: GeoRadiusMiles;
  audienceMode: AudienceMode;
  startDate: string;
  // Per-window pre-publish toggles keyed by FoodAdWindow.windowKey (D8). Overrides the
  // template default `enabled`: an entry of true switches a default-off rescue window on,
  // false switches a default-on window off. Windows without an entry keep their default.
  windowOverrides?: Record<string, boolean>;
}

/** Map a scheduled food window to the CampaignPhase shape generateCampaign expects. */
function foodWindowToPhase(window: FoodAdWindow): CampaignPhase {
  return {
    phaseType: 'booking-push',
    phaseLabel: window.windowKey,
    phaseStart: window.runDate,
    phaseEnd: null,
    adsStopTime: window.endsAtLocal,
  };
}

function buildFoodWindowAdUtmContentKey(
  window: FoodAdWindow,
  adInput: AiCampaignPayload['ad_sets'][number]['ads'][number],
  index: number,
) {
  const suffix = slugFoodUtmPart(
    adInput.creative_variant_key
    ?? adInput.creative_format
    ?? adInput.angle
    ?? adInput.name
    ?? `ad-${index + 1}`,
  );

  return `${window.windowKey}-${window.runDate}-${suffix || `ad-${index + 1}`}-${index + 1}`
    .slice(0, 160)
    .replace(/[-_]+$/g, '');
}

function slugFoodUtmPart(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

const FOOD_SERVICE_URL_LABELS: Record<FoodServiceKey, string> = {
  weekday_dinner: 'Weekday dinner',
  saturday_food: 'Saturday food',
  sunday_roast: 'Sunday roast',
};

function normaliseServiceBookingUrls(
  urls: FoodBookingBrief['serviceBookingUrls'],
  defaultBookingUrl: string,
): Partial<Record<FoodServiceKey, string>> {
  const output: Partial<Record<FoodServiceKey, string>> = {};
  if (!urls) return output;

  for (const serviceKey of ['weekday_dinner', 'saturday_food', 'sunday_roast'] as FoodServiceKey[]) {
    const value = urls[serviceKey]?.trim();
    if (!value || value === defaultBookingUrl) continue;
    const validated = validateDestinationUrl(value);

    // SEC-1: per-service URLs replace the campaign destination for their windows at
    // publish, so they must pass the same paid-destination guard as the campaign URL —
    // a trusted short link or an Anchor URL carrying campaign attribution.
    try {
      validatePaidDestinationAttribution(validated);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Invalid booking URL.';
      throw new OwnerError(`${FOOD_SERVICE_URL_LABELS[serviceKey]} booking URL: ${detail}`);
    }

    output[serviceKey] = validated;
  }

  return output;
}

/**
 * Creates a food_booking DRAFT campaign from a FoodBookingBrief: derive the London-local
 * ad windows, generate per-window booking copy, and persist one ad set per ENABLED window
 * with its intra-day start/stop, service metadata, and ad-level utm_content keys prefixed
 * by the food window for Phase-2 attribution. Budget lives on the campaign (CBO) and is
 * applied at publish.
 */
export async function createFoodBookingCampaign(
  input: CreateFoodBookingCampaignInput,
): Promise<{ campaignId: string } | { error: string }> {
  if (!featureFlags.foodBooking) {
    return { error: 'Food booking campaigns are not enabled.' };
  }

  const ctx = await requireFeatureContext('paidAds');
  const held = await refusePaidAction(ctx, { capability: 'create' });
  if (held) return { error: held };
  const { accountId } = ctx;
  const supabase = createServiceSupabaseClient();

  try {
    const brief = foodBookingBriefSchema.parse(input.brief);
    validateGeoRadiusMiles(input.geoRadiusMiles);
    const audienceMode = validateAudienceMode(input.audienceMode);
    if (input.budgetAmount <= 0) {
      throw new OwnerError('Budget must be greater than 0.');
    }
    // Guard the start date up front: calculateFoodBookingPhases does not throw on a malformed
    // value, it silently yields null-dated windows and a null campaign end_date.
    if (!isValidCalendarDate(input.startDate)) {
      throw new OwnerError('Start date must be a valid YYYY-MM-DD date.');
    }

    const destinationUrl = validateDestinationUrl(brief.bookingUrl);
    const serviceBookingUrls = normaliseServiceBookingUrls(brief.serviceBookingUrls, destinationUrl);

    // 1. Verify Meta Ads account is connected and conversion tracking is ready.
    const { data: adAccount, error: adAccountError } = await supabase
      .from('meta_ad_accounts')
      .select('setup_complete, meta_account_id, meta_pixel_id, conversion_event_name, conversion_optimisation_enabled')
      .eq('account_id', accountId)
      .maybeSingle<{
        setup_complete: boolean;
        meta_account_id: string;
        meta_pixel_id?: string | null;
        conversion_event_name?: string | null;
        conversion_optimisation_enabled?: boolean | null;
      }>();

    if (adAccountError) {
      return refusal('read the ad account', adAccountError, 'Your Meta Ads account could not be checked. Please try again.');
    }
    if (!adAccount?.setup_complete) {
      return {
        error:
          'Meta Ads account not connected. Please complete the Meta Ads setup in Connections before creating a campaign.',
      };
    }

    // 2. Venue context for AI copy.
    const { data: accountRow, error: accountError } = await supabase
      .from('accounts')
      .select('display_name')
      .eq('id', accountId)
      .single<{ display_name: string | null }>();
    const { data: postingDefaults, error: defaultsError } = await supabase
      .from('posting_defaults')
      .select('venue_location')
      .eq('account_id', accountId)
      .maybeSingle<{ venue_location: string | null }>();
    if (accountError || defaultsError) {
      return refusal('read the venue details', accountError ?? defaultsError, 'Your venue details could not be loaded. Please try again.');
    }
    const venueName = accountRow?.display_name?.trim() || 'our venue';
    const venueLocation = postingDefaults?.venue_location?.trim() || 'Configured local venue';

    // 3. Derive windows, apply any per-window pre-publish toggles, then keep only the
    //    enabled ones (one Meta ad set per window).
    const allWindows = calculateFoodBookingPhases(brief, input.startDate);
    const enabledWindows = allWindows.filter(
      (window) => input.windowOverrides?.[window.windowKey] ?? window.enabled,
    );
    if (enabledWindows.length === 0) {
      return { error: 'No ad windows are enabled for the selected services and dates.' };
    }
    // Normalise each window's budget weight to a % of the campaign budget (raw template weights do
    // not sum to 100). This is what publish persists and feeds to the CBO spend-cap preflight, and
    // it makes the brief's dayWeighting / manualDayWeights actually shape delivered budget.
    const weightedWindows = withNormalisedBudgetWeights(enabledWindows, {
      dayWeighting: brief.dayWeighting,
      manualDayWeights: brief.manualDayWeights,
    });

    const lastWindow = enabledWindows[enabledWindows.length - 1]!;
    const endDate = lastWindow.runDate;
    const phases = enabledWindows.map(foodWindowToPhase);
    const foodHooks = brief.foodHooks.map((hook) => hook.trim()).filter(Boolean);

    // 4. Generate per-window booking copy (forces BOOK_NOW + validates per window).
    const rawPayload = await generateCampaign({
      usageAccountId: accountId,
      campaignKind: 'food_booking',
      promotionName: input.promotionName,
      problemBrief: input.problemBrief,
      destinationUrl,
      sourceSnapshot: {
        campaignKind: 'food_booking',
        bookingUrl: brief.bookingUrl,
        serviceBookingUrls,
      },
      venueName,
      venueLocation,
      budgetAmount: input.budgetAmount,
      budgetType: input.budgetType,
      phases,
      foodWindows: enabledWindows,
      foodHooks,
      // CR-3: pass the brief's service hours so copy reflects the venue's real service and
      // last-orders times rather than the default schedule.
      foodServices: brief.services,
    });

    // Ad sets are parallel to enabled windows. Attach each window's stable key to its ads
    // as the utm_content key so Phase-2 attribution segments cleanly per window.
    const payload = applyCampaignEffectivenessMetadata(applyDeterministicCampaignNames(rawPayload, {
      audienceMode,
      geoRadiusMiles: input.geoRadiusMiles,
      resolvedInterests: [],
    }));

    const conversionConfig = await getConversionOptimisationConfig(supabase, accountId);
    const sourceSnapshot: Record<string, unknown> = {
      campaignKind: 'food_booking',
      bookingUrl: brief.bookingUrl,
      serviceBookingUrls,
      bookingConversionOptimised: true,
      bookingConversionReady: conversionConfig.ready,
      bookingConversionIssues: conversionConfig.issues,
      conversionEventName: conversionConfig.eventName,
      metaPixelId: conversionConfig.pixelId,
      foodSchedule: weightedWindows,
      // Store the original brief + per-window toggles so Phase 3 can re-materialise the
      // schedule (the derived foodSchedule alone is not enough to regenerate windows).
      brief,
      windowOverrides: input.windowOverrides ?? {},
      geoRadiusMiles: input.geoRadiusMiles,
      audienceMode,
    };

    const qualitySnapshot = buildCampaignQualitySnapshot({
      campaignKind: 'food_booking',
      destinationUrl,
      budgetAmount: input.budgetAmount,
      budgetType: input.budgetType,
      audienceMode,
      conversionReady: conversionConfig.ready,
      capiReady: conversionConfig.capiReady,
      adSets: payload.ad_sets,
    });
    const audienceStrategy = buildAudienceStrategy({
      audienceMode,
      geoRadiusMiles: input.geoRadiusMiles,
      resolvedInterestCount: 0,
      campaignKind: 'food_booking',
      phases: payload.ad_sets,
    });

    await assertCampaignMediaBelongsToBrand(supabase, accountId, payload.ad_sets);

    // 5. Persist campaign.
    const { data: campaignRow, error: campaignError } = await supabase
      .from('meta_campaigns')
      .insert({
        account_id: accountId,
        name: payload.campaign_name,
        objective: payload.objective,
        problem_brief: input.problemBrief,
        ai_rationale: payload.rationale,
        budget_type: input.budgetType,
        budget_amount: input.budgetAmount,
        geo_radius_miles: input.geoRadiusMiles,
        audience_mode: audienceMode,
        audience_interest_keywords: [],
        resolved_interests: [],
        start_date: input.startDate,
        end_date: endDate,
        status: 'DRAFT',
        special_ad_category: payload.special_ad_category,
        campaign_kind: 'food_booking',
        source_type: 'food_booking',
        source_id: null,
        destination_url: destinationUrl,
        quality_score: qualitySnapshot.score,
        quality_status: qualitySnapshot.status,
        quality_issues: qualitySnapshot.issues,
        audience_strategy: audienceStrategy,
        source_snapshot: sourceSnapshot,
      })
      .select('id')
      .single<{ id: string }>();

    if (campaignError) return refusal('save the food campaign', campaignError, 'The campaign was not saved. Please try again.');
    if (!campaignRow) return { error: 'The campaign was not saved. Please try again.' };

    const campaignId = campaignRow.id;

    // 6. Persist one ad set per enabled window, mapping food fields and the window key.
    for (let index = 0; index < enabledWindows.length; index++) {
      const window = weightedWindows[index]!;
      const adSetInput = payload.ad_sets[index]!;

      const { data: adSetRow, error: adSetError } = await supabase
        .from('ad_sets')
        .insert({
          campaign_id: campaignId,
          name: adSetInput.name,
          phase_start: window.runDate,
          phase_end: window.runDate,
          ads_start_time: window.startsAtLocal,
          ads_stop_time: window.endsAtLocal,
          service_key: window.serviceKey,
          decision_stage: window.decisionStage,
          budget_weight: window.budgetWeight,
          targeting: adSetInput.targeting,
          placements: adSetInput.placements,
          optimisation_goal: adSetInput.optimisation_goal,
          bid_strategy: adSetInput.bid_strategy,
          status: 'DRAFT',
        })
        .select('id')
        .single<{ id: string }>();

      if (adSetError) {
        await deletePartialCampaignDraft(supabase, campaignId);
        return refusal('save a food ad set', adSetError, 'The campaign was not saved. Please try again.');
      }
      if (!adSetRow) {
        await deletePartialCampaignDraft(supabase, campaignId);
        return { error: 'The campaign was not saved. Please try again.' };
      }

      const adSetId = adSetRow.id;

      for (let adIndex = 0; adIndex < adSetInput.ads.length; adIndex++) {
        const adInput = adSetInput.ads[adIndex]!;
        const { error: adError } = await supabase.from('ads').insert({
          adset_id: adSetId,
          name: adInput.name,
          headline: adInput.headline,
          primary_text: adInput.primary_text,
          description: adInput.description,
          cta: adInput.cta,
          creative_brief: adInput.creative_brief,
          angle: adInput.angle ?? null,
          creative_format: adInput.creative_format ?? null,
          creative_variant_key: adInput.creative_variant_key ?? null,
          // Keep the window/date prefix for service attribution, then add an ad suffix so
          // publish preflight and ad-level booking attribution still see unique keys.
          utm_content_key: buildFoodWindowAdUtmContentKey(window, adInput, adIndex),
          media_asset_id: adInput.media_asset_id ?? null,
          status: 'DRAFT',
        });

        if (adError) {
          await deletePartialCampaignDraft(supabase, campaignId);
          return refusal('save a food ad', adError, 'The campaign was not saved. Please try again.');
        }
      }
    }

    await logPublishAuditEvent({
      accountId,
      operationType: 'state_transition',
      resourceType: 'content_item',
      resourceId: campaignId,
      details: {
        action: 'create_food_booking_campaign',
        services: brief.services.filter((service) => service.enabled).map((service) => service.serviceKey),
        weeks: brief.weeks,
        windowCount: enabledWindows.length,
      },
    });

    revalidatePath('/campaigns');
    return { campaignId };
  } catch (err) {
    if (err instanceof z.ZodError) {
      return { error: err.issues[0]?.message ?? 'Invalid food booking brief.' };
    }
    return refusal('create the food campaign', err, 'The campaign could not be created. Please try again.');
  }
}

// ---------------------------------------------------------------------------
// getCampaigns
// ---------------------------------------------------------------------------

/**
 * Returns all campaigns for the authenticated account, ordered newest-first.
 */
export async function getCampaigns(): Promise<Campaign[]> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();
  const { rows } = await readCapped<CampaignDbRow>(
    DASHBOARD_CAMPAIGN_CAP,
    (from, to) =>
      supabase
        .from('meta_campaigns')
        .select('*')
        .eq('account_id', accountId)
        .is('archived_at', null)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to),
    'your campaigns',
  );
  return rows.map(dbRowToCampaign);
}

// ---------------------------------------------------------------------------
// getCampaignWithTree
// ---------------------------------------------------------------------------

/**
 * Returns a single campaign with nested ad_sets and ads.
 */
export async function getCampaignWithTree(campaignId: string): Promise<Campaign | null> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();

  const { data, error } = await supabase
    .from('meta_campaigns')
    .select('*, ad_sets ( *, ads (*) )')
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .is('archived_at', null)
    .maybeSingle<CampaignDbRowWithTree>();

  if (error) throw error;
  if (!data) return null;

  const campaign = dbRowToCampaignWithTree(data);

  // The same attribution as the list: every campaign of the brand is needed, so a booking that
  // matches two of them is credited to one. Removed campaigns stay in, so their bookings are not
  // credited to another campaign. Only the columns attribution reads.
  // A failed read must not take the page down, because Pause is on it.
  try {
    const attributionRows = await mustReadAll<OptimisationCampaignRow>(
      (from, to) =>
        supabase
          .from('meta_campaigns')
          .select('id, account_id, meta_campaign_id, name, destination_url, source_type, source_id, source_snapshot, campaign_kind, start_date, end_date, status, last_synced_at, metrics_conversions, ad_sets ( id, ads ( id, utm_content_key ) )')
          .eq('account_id', accountId)
          .order('id')
          .range(from, to)
          .returns<OptimisationCampaignRow[]>(),
      'your campaigns',
    );
    const { stats, truncated } = await loadCampaignBookingStats(supabase, accountId, attributionRows);
    const figures = truncated ? { ...campaign, bookingsTruncated: true } : campaign;
    const bookings = stats.get(campaign.id);

    // applyFirstPartyBookingCount spreads the campaign, preserving the nested adSets tree.
    return applyFirstPartyBookingCount(figures, bookings?.bookings ?? 0, bookings?.value ?? 0);
  } catch (readError) {
    logger.error('failed to load the tracked bookings', toLoggableError(readError), { campaignId });
    return withoutTrackedBookings(campaign);
  }
}

export async function getCampaignOptimisationActions(campaignId: string): Promise<OptimisationActionSummary[]> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();

  return fetchOptimisationActionSummaries(supabase, accountId, { campaignId });
}

// ---------------------------------------------------------------------------
// getCampaignDashboard
// ---------------------------------------------------------------------------

/** The newest campaigns the list reads. The page says so when there are more. */
const DASHBOARD_CAMPAIGN_CAP = 200;

export async function getCampaignDashboard(): Promise<CampaignDashboardModel> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();
  const notices: string[] = [];

  const [campaignRead, actions, eventBookingInsights] = await Promise.all([
    readCapped<CampaignDbRowWithTree>(
      DASHBOARD_CAMPAIGN_CAP,
      (from, to) =>
        supabase
          .from('meta_campaigns')
          .select('*, ad_sets ( *, ads (*) )')
          .eq('account_id', accountId)
          .order('created_at', { ascending: false })
          .order('id')
          .range(from, to),
      'your campaigns',
    ),
    fetchOptimisationActionSummaries(supabase, accountId),
    fetchEventBookingInsights(accountId, { supabase }).catch((error) => {
      logger.error('failed to load event booking insights', toLoggableError(error));
      notices.push('Event booking insights could not be loaded. Refresh the page to try again.');
      return EMPTY_EVENT_BOOKING_INSIGHTS;
    }),
  ]);

  const campaigns = campaignRead.rows.map(dbRowToCampaignWithTree);
  const [bookingStats, foodBookingInsights] = await Promise.all([
    loadCampaignBookingStats(supabase, accountId, campaignRead.rows).catch((error) => {
      logger.error('failed to load the tracked bookings', toLoggableError(error));
      notices.push('Bookings could not be loaded, so only the bookings Meta reports are shown. Refresh the page to try again.');
      return null;
    }),
    fetchFoodBookingInsights(accountId, campaigns, { supabase }).catch((error) => {
      logger.error('failed to load food booking insights', toLoggableError(error));
      notices.push('Food booking insights could not be loaded. Refresh the page to try again.');
      return EMPTY_FOOD_BOOKING_INSIGHTS;
    }),
  ]);

  if (campaignRead.truncated) {
    notices.push(`Only your newest ${DASHBOARD_CAMPAIGN_CAP} campaigns are shown, and the totals cover those alone.`);
  }
  if (bookingStats?.truncated || eventBookingInsights.truncated || foodBookingInsights.truncated) {
    notices.push('There are more tracked bookings than can be read at once, so the oldest are not counted.');
  }

  return {
    ...buildCampaignDashboard(campaigns, actions, eventBookingInsights, {
      firstPartyBookingStats: bookingStats?.stats,
      bookingsUnavailable: bookingStats === null,
      foodBookingInsights,
    }),
    notices,
  };
}

/** Waiting recommendations are read apart from the history, so neither pushes the other off. */
const PLANNED_RECOMMENDATION_LIMIT = 100;
const RECOMMENDATION_HISTORY_LIMIT = 20;

async function fetchOptimisationActionSummaries(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
  options?: { campaignId?: string },
): Promise<OptimisationActionSummary[]> {
  const runQuery = (selectColumns: string, waiting: boolean, legacy: boolean) => {
    let query = supabase
      .from('meta_optimisation_actions')
      .select(selectColumns)
      .eq('account_id', accountId);

    if (options?.campaignId) {
      query = query.eq('campaign_id', options.campaignId);
    }
    if (waiting) {
      query = query.eq('status', 'planned');
    } else {
      query = query.neq('status', 'planned');
      // Advice a later run replaced is not history worth showing.
      if (!legacy) query = query.is('recommendation_payload->>supersededAt', null);
    }

    return query
      .order('created_at', { ascending: false })
      .limit(waiting ? PLANNED_RECOMMENDATION_LIMIT : RECOMMENDATION_HISTORY_LIMIT);
  };
  const read = async (selectColumns: string, legacy: boolean) => {
    const [waiting, history] = await Promise.all([
      runQuery(selectColumns, true, legacy),
      runQuery(selectColumns, false, legacy),
    ]);
    return {
      error: waiting.error ?? history.error,
      rows: [...(waiting.data ?? []), ...(history.data ?? [])] as unknown as OptimisationActionDbRow[],
    };
  };

  let result = await read(OPTIMISATION_ACTION_SELECT, false);
  if (result.error && isMissingOptimisationRecommendationSchemaError(result.error)) {
    logger.warn('optimisation recommendation columns are missing; showing the older action history');
    result = await read(LEGACY_OPTIMISATION_ACTION_SELECT, true);
  }
  if (result.error) throw result.error;

  return result.rows
    .filter((row) => !isOptimisationActionForFinishedCampaign(row))
    .map(dbRowToOptimisationActionSummary);
}

/** Puts a waiting recommendation aside. The optimiser does not raise it again for 30 days. */
export async function dismissOptimisationRecommendation(
  actionId: string,
): Promise<{ success: true } | { error: string }> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();
  const failed = 'The recommendation was not dismissed. Please try again.';

  const { data: action, error: readError } = await supabase
    .from('meta_optimisation_actions')
    .select('id, campaign_id, status, recommendation_payload')
    .eq('id', actionId)
    .eq('account_id', accountId)
    .maybeSingle<{ id: string; campaign_id: string; status: string; recommendation_payload: Record<string, unknown> | null }>();
  if (readError) return refusal('read a recommendation to dismiss', readError, failed);
  if (!action || action.status !== 'planned') return { error: 'This recommendation has already been handled.' };

  const { data: updated, error } = await supabase
    .from('meta_optimisation_actions')
    .update({
      status: 'skipped',
      recommendation_payload: { ...(action.recommendation_payload ?? {}), dismissedAt: new Date().toISOString() },
    })
    .eq('id', actionId)
    .eq('account_id', accountId)
    .eq('status', 'planned')
    .select('id');
  if (error) return refusal('dismiss a recommendation', error, failed);
  if (!updated?.length) return { error: 'This recommendation has already been handled.' };

  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${action.campaign_id}`);
  return { success: true };
}

export async function syncCampaignDashboardPerformance(): Promise<{ success: true; synced: number; failed: number } | { error: string; synced: number; failed: number }> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();

  const { data: campaigns, error } = await supabase
    .from('meta_campaigns')
    .select('id')
    .eq('account_id', accountId)
    .is('archived_at', null)
    .not('meta_campaign_id', 'is', null)
    .in('status', ['ACTIVE', 'PAUSED', 'NEEDS_ATTENTION']);

  if (error) {
    return { ...refusal('list campaigns to sync', error, 'Your campaigns could not be loaded, so nothing was synced.'), synced: 0, failed: 0 };
  }

  let synced = 0;
  let failed = 0;

  for (const campaign of campaigns ?? []) {
    try {
      const result = await syncMetaCampaignPerformance(campaign.id, { accountId, supabase });
      if (result?.failed) failed++;
      else synced++;
    } catch (syncError) {
      failed++;
      logger.error('failed to sync a campaign', toLoggableError(syncError), { campaignId: campaign.id });
    }
  }

  revalidatePath('/campaigns');

  if (failed > 0) {
    return { error: `${failed} campaign${failed === 1 ? '' : 's'} failed to sync.`, synced, failed };
  }

  return { success: true, synced, failed };
}

export async function runCampaignDashboardOptimisation(
  modeOrFormData: 'recommend' | 'apply' | 'dry_run' | FormData = 'recommend',
): Promise<
  | { success: true; synced: number; syncFailed: number; evaluatedAdSets: number; plannedActions: number; appliedActions: number; failedActions: number }
  | { error: string }
> {
  try {
    const { accountId } = await requireFeatureContext('paidAds');
    const supabase = createServiceSupabaseClient();
    const syncResult = await syncCampaignDashboardPerformance();
    const mode = modeOrFormData === 'apply' || modeOrFormData === 'dry_run' ? modeOrFormData : 'recommend';
    const result = await runMetaCampaignOptimisation({ accountId, mode, supabase });

    revalidatePath('/campaigns');
    return {
      success: true,
      synced: syncResult.synced,
      syncFailed: syncResult.failed,
      evaluatedAdSets: result.evaluatedAdSets,
      plannedActions: result.plannedActions,
      appliedActions: result.appliedActions,
      failedActions: result.failedActions,
    };
  } catch (error) {
    unstable_rethrow(error);
    if (isMissingOptimisationRecommendationSchemaError(error)) {
      return { error: 'Database migration missing: apply the conversion-first optimiser migration before running recommendations.' };
    }
    return refusal('run the optimiser', error, 'Recommendations could not be refreshed. Please try again.');
  }
}

interface RecommendationActionRow {
  id: string;
  campaign_id: string;
  adset_id: string | null;
  ad_id: string | null;
  action_type: string;
  status: string;
  recommendation_payload: Record<string, unknown> | null;
}

interface CopyProposal {
  name: string;
  headline: string;
  primaryText: string;
  description: string;
  cta: CtaType;
  angle: string;
}

interface ApplyRecommendationAdRow {
  id: string;
  adset_id: string;
  meta_ad_id: string | null;
  name: string;
  status: string;
  media_asset_id: string | null;
  creative_format: string | null;
}

interface ApplyRecommendationAdSetRow {
  id: string;
  campaign_id: string;
  meta_adset_id: string | null;
  adset_media_asset_id: string | null;
  name: string;
  service_key: string | null;
}

interface ApplyRecommendationCampaignRow {
  id: string;
  account_id: string;
  name: string;
  destination_url: string | null;
  campaign_kind: string | null;
  source_snapshot: Record<string, unknown> | null;
  /** Absent until migration 20260922160000 is applied; nobody can set it before then. */
  controlled_test?: boolean | null;
}

const CONTROLLED_TEST_REWRITE_ERROR =
  'This campaign is marked as a controlled test, so copy rewrites are switched off: a new ad added mid-test takes over the ad set’s delivery. End the controlled test on the campaign page first.';

interface ApplyRecommendationAdAccountRow {
  meta_account_id: string | null;
}

export async function applyOptimisationRecommendation(
  actionId: string,
): Promise<{ success: true; replacementAdId?: string } | { error: string }> {
  const ctx = await requireFeatureContext('paidAds');
  const held = await refusePaidAction(ctx, { capability: 'create' });
  if (held) return { error: held };
  const { accountId, user } = ctx;
  const supabase = createServiceSupabaseClient();

  const { data: action, error: actionError } = await supabase
    .from('meta_optimisation_actions')
    .select('id, campaign_id, adset_id, ad_id, action_type, status, recommendation_payload')
    .eq('id', actionId)
    .eq('account_id', accountId)
    .maybeSingle<RecommendationActionRow>();

  if (isMissingOptimisationRecommendationSchemaError(actionError)) {
    return { error: 'Database migration missing: apply the conversion-first optimiser migration before approving recommendations.' };
  }
  if (actionError) return refusal('read a recommendation', actionError, 'The recommendation was not applied. Please try again.');
  if (!action) return { error: 'Optimisation recommendation not found.' };
  if (action.action_type !== 'copy_rewrite') return { error: 'Only copy rewrite recommendations can be approved.' };
  if (action.status !== 'planned') return { error: 'This recommendation has already been handled.' };
  if (!action.ad_id || !action.adset_id) return { error: 'Copy recommendation is missing its ad reference.' };

  const proposal = parseCopyProposal(action.recommendation_payload);
  if (!proposal) return { error: 'Copy recommendation is missing proposed copy.' };

  const [{ data: ad, error: adError }, { data: adSet, error: adSetError }, { data: campaign, error: campaignError }] =
    await Promise.all([
      supabase
        .from('ads')
        .select('id, adset_id, meta_ad_id, name, status, media_asset_id, creative_format')
        .eq('id', action.ad_id)
        .maybeSingle<ApplyRecommendationAdRow>(),
      supabase
        .from('ad_sets')
        .select('id, campaign_id, meta_adset_id, adset_media_asset_id, name, service_key')
        .eq('id', action.adset_id)
        .maybeSingle<ApplyRecommendationAdSetRow>(),
      supabase
        .from('meta_campaigns')
        // '*' so this still loads before the controlled_test migration is applied.
        .select('*')
        .eq('id', action.campaign_id)
        .eq('account_id', accountId)
        .is('archived_at', null)
        .maybeSingle<ApplyRecommendationCampaignRow>(),
    ]);

  const loadError = adError ?? adSetError ?? campaignError;
  if (loadError) return refusal('read the recommendation ad', loadError, 'The recommendation was not applied. Please try again.');
  if (!ad || !adSet || !campaign) return { error: 'Could not load the ad, ad set, or campaign for this recommendation.' };
  if (campaign.controlled_test === true) return { error: CONTROLLED_TEST_REWRITE_ERROR };

  // A stored proposal can predate the public-copy rules (on 22 September 2026 one published the
  // internal campaign name), so check it again before it can reach an ad.
  const copyProblems = rewriteProposalProblems(proposal, campaign);
  if (copyProblems.length > 0) {
    return skipRecommendation(
      supabase,
      action.id,
      `Not applied: the proposed copy failed the copy checks (${copyProblems.join('; ')}). Nothing was changed.`,
    );
  }

  // Record who is applying before anything changes; without that record, nothing changes.
  const audit = { accountId, userId: user.id, actionId: action.id };
  try {
    await logOptimisationAuditEvent(supabase, {
      ...audit,
      operationType: 'optimisation_rewrite_apply_attempt',
      details: { campaignId: campaign.id, adId: ad.id, headline: proposal.headline },
    });
  } catch (auditError) {
    return refusal('record who is applying', auditError, 'The recommendation was not applied. Please try again.');
  }
  const recordFailure = (message: string) => logOptimisationAuditEventBestEffort(supabase, {
    ...audit,
    operationType: 'optimisation_rewrite_apply_failed',
    details: { error: message },
  });
  const fail = async (message: string) => {
    await recordFailure(message);
    return failRecommendation(supabase, action.id, message);
  };

  // Claim the recommendation before anything is created. Two overlapping applies (a double
  // submission of the approve form) would otherwise both read the campaign's keys, build the same
  // "unique" utm_content key and create two replacement ads sharing it, so a booking could be
  // credited to the wrong one. Only the apply that flips 'planned' here carries on.
  const { data: claimedAction, error: claimError } = await supabase
    .from('meta_optimisation_actions')
    .update({ status: 'applied', applied_at: new Date().toISOString(), error: null })
    .eq('id', action.id)
    .eq('account_id', accountId)
    .eq('status', 'planned')
    .select('id')
    .maybeSingle<{ id: string }>();

  if (claimError) {
    await recordFailure(claimError.message);
    return refusal('claim a recommendation', claimError, 'The recommendation was not applied. Please try again.');
  }
  if (!claimedAction) {
    return { error: 'This recommendation is already being applied.' };
  }

  // Hands the claim back, with the reason, after a failure that changed nothing, so the owner can
  // try again. A failure that did reach Meta goes through fail() instead and stays failed.
  const releaseClaim = async (message: string): Promise<{ error: string }> => {
    await supabase
      .from('meta_optimisation_actions')
      .update({ status: 'planned', applied_at: null, error: message })
      .eq('id', action.id)
      .eq('account_id', accountId);
    return { error: message };
  };

  if (!ad.meta_ad_id || ad.status !== 'ACTIVE' || !adSet.meta_adset_id) {
    const { error: updateError } = await supabase
      .from('ads')
      .update({
        headline: proposal.headline,
        primary_text: proposal.primaryText,
        description: proposal.description,
        cta: proposal.cta,
        angle: proposal.angle,
        name: proposal.name,
      })
      .eq('id', ad.id);

    if (updateError) {
      await recordFailure(updateError.message);
      return releaseClaim('The recommendation was not applied. Please try again.');
    }

    await markRecommendationApplied(supabase, action.id, { replacementAdId: null });
    await logOptimisationAuditEventBestEffort(supabase, {
      ...audit,
      operationType: 'optimisation_rewrite_applied',
      details: { campaignId: campaign.id, updatedDraftAdId: ad.id, replacementAdId: null },
    });
    revalidatePath('/campaigns');
    revalidatePath(`/campaigns/${campaign.id}`);
    return { success: true };
  }

  if (!campaign.destination_url) {
    return fail('Campaign is missing its paid CTA URL.');
  }

  const { data: adAccountRow, error: adAccountError } = await supabase
    .from('meta_ad_accounts')
    .select('meta_account_id')
    .eq('account_id', accountId)
    .maybeSingle<ApplyRecommendationAdAccountRow>();

  if (adAccountError) {
    await recordFailure(adAccountError.message);
    return releaseClaim('The recommendation was not applied. Please try again.');
  }

  let recommendationAccessToken: string | null = null;
  try {
    ({ accessToken: recommendationAccessToken } = await getMetaAdAccountTokens(supabase, accountId));
  } catch (tokenError) {
    logger.error('could not load the Meta Ads token', toLoggableError(tokenError));
    const message = 'Your Meta Ads sign-in could not be loaded. Reconnect it in Connections.';
    await recordFailure(message);
    return releaseClaim(message);
  }
  if (!recommendationAccessToken || !adAccountRow?.meta_account_id) {
    return fail('Meta Ads account is not connected.');
  }
  const adAccount = { access_token: recommendationAccessToken, meta_account_id: adAccountRow.meta_account_id };

  const { data: fbConnection, error: fbError } = await supabase
    .from('social_connections')
    .select('metadata')
    .eq('account_id', accountId)
    .eq('provider', 'facebook')
    .maybeSingle<{ metadata: { pageId?: string } | null }>();

  if (fbError) {
    await recordFailure(fbError.message);
    return releaseClaim('The recommendation was not applied. Please try again.');
  }
  const pageId = fbConnection?.metadata?.pageId;
  if (!pageId) {
    return fail('Facebook Page not connected.');
  }

  const effectiveAssetId = ad.media_asset_id ?? adSet.adset_media_asset_id;
  if (!effectiveAssetId) {
    return fail('The original ad has no media asset to reuse.');
  }

  let replacementAdId: string | null = null;
  let metaAdCreated = false;
  try {
    const { data: assetRow, error: assetError } = await supabase
      .from('media_assets')
      .select('storage_path')
      .eq('id', effectiveAssetId)
      .eq('account_id', accountId)
      .single<{ storage_path: string }>();

    if (assetError || !assetRow?.storage_path) {
      throw new Error('Could not load the original ad media.');
    }

    const storagePath = assetRow.storage_path.startsWith(`${MEDIA_BUCKET}/`)
      ? assetRow.storage_path.slice(MEDIA_BUCKET.length + 1)
      : assetRow.storage_path;
    const { data: signed, error: signError } = await supabase.storage
      .from(MEDIA_BUCKET)
      .createSignedUrl(storagePath, 300);

    if (signError || !signed?.signedUrl) {
      throw new Error('Could not prepare the original ad media.');
    }

    // The replacement gets its own utm_content key and per-ad short link, built as publishing
    // builds them, so bookings made through it are credited to it. The campaign's main short link
    // cannot carry the key: its target already sets utm_content=meta_ads_main, and the management
    // app's redirect keeps a stored utm_* value over one added to the link.
    const { data: campaignAdSets, error: campaignAdsError } = await supabase
      .from('ad_sets')
      .select('ads(utm_content_key)')
      .eq('campaign_id', campaign.id);
    if (campaignAdsError) throw new Error(campaignAdsError.message);

    const takenUtmContentKeys = ((campaignAdSets ?? []) as unknown as Array<{
      ads: Array<{ utm_content_key: string | null }> | null;
    }>).flatMap((row) => (row.ads ?? []).map((campaignAd) => campaignAd.utm_content_key));
    // Same image as the original ad, so the same creative format.
    const creativeFormat = normaliseCreativeFormat(ad.creative_format);
    const attributionParts = {
      campaignName: campaign.name,
      adSetName: adSet.name,
      adName: proposal.name,
      angle: proposal.angle,
      creativeFormat,
    };
    const creativeVariantKey = buildCreativeVariantKey(attributionParts);
    const utmContentKey = uniqueAdUtmContentKey(buildAdUtmContentKey(attributionParts), takenUtmContentKeys);

    const trackedSourceSnapshot = await ensureManagementMetaAdVariantLinks({
      campaignKind: campaign.campaign_kind,
      campaignName: campaign.name,
      destinationUrl: campaign.destination_url,
      sourceSnapshot: campaign.source_snapshot,
      variants: collectManagementMetaAdVariants({
        campaignName: campaign.name,
        adSets: [{
          name: adSet.name,
          ads: [{
            name: proposal.name,
            angle: proposal.angle,
            creative_format: creativeFormat,
            creative_variant_key: creativeVariantKey,
            utm_content_key: utmContentKey,
          }],
        }],
      }),
    });
    const { error: snapshotError } = await supabase
      .from('meta_campaigns')
      .update({ source_snapshot: trackedSourceSnapshot })
      .eq('id', campaign.id)
      .eq('account_id', accountId);
    if (snapshotError) throw new Error(snapshotError.message);

    const { data: replacementRow, error: replacementError } = await supabase
      .from('ads')
      .insert({
        adset_id: adSet.id,
        name: proposal.name,
        headline: proposal.headline,
        primary_text: proposal.primaryText,
        description: proposal.description,
        cta: proposal.cta,
        angle: proposal.angle,
        media_asset_id: effectiveAssetId,
        creative_brief: 'Approved copy rewrite from conversion-first optimiser.',
        creative_format: creativeFormat,
        creative_variant_key: creativeVariantKey,
        utm_content_key: utmContentKey,
        status: 'DRAFT',
      })
      .select('id')
      .single<{ id: string }>();

    if (replacementError || !replacementRow) {
      throw new Error(replacementError?.message ?? 'Could not create replacement ad row.');
    }
    replacementAdId = replacementRow.id;

    const { hash } = await uploadMetaImage(adAccount.meta_account_id, adAccount.access_token, signed.signedUrl);
    const creative = await createMetaAdCreative({
      accessToken: adAccount.access_token,
      adAccountId: adAccount.meta_account_id,
      name: proposal.name,
      pageId,
      linkUrl: resolveAdLinkUrl({
        campaignKind: campaign.campaign_kind,
        destinationUrl: campaign.destination_url,
        sourceSnapshot: trackedSourceSnapshot,
        serviceKey: adSet.service_key,
        utmContentKey,
      }),
      imageHash: hash,
      message: proposal.primaryText,
      headline: proposal.headline,
      description: proposal.description,
      callToActionType: campaign.campaign_kind === 'event' ? 'BOOK_NOW' : proposal.cta,
    });
    // Created PAUSED: a new ad in a live ad set takes over its delivery within hours (on
    // 22 September 2026 it broke a running message test), so it only starts when the owner
    // switches it on with activateOptimisationReplacementAd.
    const metaAd = await createMetaAd({
      accessToken: adAccount.access_token,
      adAccountId: adAccount.meta_account_id,
      name: proposal.name,
      adsetId: adSet.meta_adset_id,
      creativeId: creative.id,
      status: 'PAUSED',
    });
    metaAdCreated = true;

    const { error: replacementUpdateError } = await supabase
      .from('ads')
      .update({
        meta_creative_id: creative.id,
        meta_ad_id: metaAd.id,
        status: 'PAUSED',
        meta_status: 'PAUSED',
      })
      .eq('id', replacementAdId);

    if (replacementUpdateError) throw new Error(replacementUpdateError.message);

    await markRecommendationApplied(supabase, action.id, { replacementAdId });
    await logOptimisationAuditEventBestEffort(supabase, {
      ...audit,
      operationType: 'optimisation_rewrite_applied',
      details: { campaignId: campaign.id, replacementAdId, metaAdId: metaAd.id, createdPaused: true },
    });
    revalidatePath('/campaigns');
    revalidatePath(`/campaigns/${campaign.id}`);
    return { success: true, replacementAdId };
  } catch (error) {
    if (replacementAdId && !metaAdCreated) {
      await supabase.from('ads').delete().eq('id', replacementAdId);
    }
    try {
      unstable_rethrow(error);
    } catch (signInRedirect) {
      // The session ended mid-apply. The only sign-in check in this block is the click-link
      // step, which runs before anything is written or sent to Meta, so hand the claim back
      // (the owner can apply it again after signing in) and let the redirect through.
      const message = 'Your session ended before this was applied. Sign in and apply it again.';
      await recordFailure(message);
      await releaseClaim(message);
      throw signInRedirect;
    }
    logger.error('could not create the replacement ad', toLoggableError(error));
    return fail(metaRefusal(error, 'The replacement ad could not be created. Check Ads Manager before trying again.'));
  }
}

interface ActivateReplacementActionRow {
  id: string;
  campaign_id: string;
  action_type: string;
  status: string;
  replacement_ad_id: string | null;
}

interface ActivateReplacementAdRow {
  id: string;
  adset_id: string;
  meta_ad_id: string | null;
  status: string;
}

/**
 * Switches on a replacement ad that Apply created paused. A separate, explicit step so nothing
 * the optimiser proposes starts spending until the owner has checked it.
 */
export async function activateOptimisationReplacementAd(
  actionId: string,
): Promise<{ success: true } | { error: string }> {
  const ctx = await requireFeatureContext('paidAds');
  const refused = await refusePaidAction(ctx, { owner: true, capability: 'publish' });
  if (refused) return { error: refused };
  const { accountId, user } = ctx;
  const supabase = createServiceSupabaseClient();

  const { data: action, error: actionError } = await supabase
    .from('meta_optimisation_actions')
    .select('id, campaign_id, action_type, status, replacement_ad_id')
    .eq('id', actionId)
    .eq('account_id', accountId)
    .maybeSingle<ActivateReplacementActionRow>();

  if (actionError) return refusal('switch on a replacement ad', actionError, 'The ad was not switched on. Please try again.');
  if (!action || action.action_type !== 'copy_rewrite' || action.status !== 'applied' || !action.replacement_ad_id) {
    return { error: 'There is no paused replacement ad to switch on for this recommendation.' };
  }

  const [{ data: campaign, error: campaignError }, { data: replacement, error: replacementError }] = await Promise.all([
    supabase
      .from('meta_campaigns')
      // '*' so this still loads before the controlled_test migration is applied.
      .select('*')
      .eq('id', action.campaign_id)
      .eq('account_id', accountId)
      .is('archived_at', null)
      .maybeSingle<{ id: string; controlled_test?: boolean | null }>(),
    supabase
      .from('ads')
      .select('id, adset_id, meta_ad_id, status')
      .eq('id', action.replacement_ad_id)
      .maybeSingle<ActivateReplacementAdRow>(),
  ]);

  if (campaignError) return refusal('switch on a replacement ad', campaignError, 'The ad was not switched on. Please try again.');
  if (replacementError) return refusal('switch on a replacement ad', replacementError, 'The ad was not switched on. Please try again.');
  if (!campaign || !replacement) return { error: 'Could not load the campaign or the replacement ad.' };
  if (campaign.controlled_test === true) return { error: CONTROLLED_TEST_REWRITE_ERROR };
  if (!replacement.meta_ad_id) return { error: 'The replacement ad was never created on Meta.' };
  if (replacement.status !== 'PAUSED') return { error: 'The replacement ad is not paused, so there is nothing to switch on.' };

  // The replacement id comes from our own action row, but confirm it sits in this campaign.
  const { data: adSet, error: adSetError } = await supabase
    .from('ad_sets')
    .select('id, campaign_id')
    .eq('id', replacement.adset_id)
    .maybeSingle<{ id: string; campaign_id: string }>();

  if (adSetError) return refusal('switch on a replacement ad', adSetError, 'The ad was not switched on. Please try again.');
  if (!adSet || adSet.campaign_id !== campaign.id) return { error: 'The replacement ad does not belong to this campaign.' };

  let replacementAccessToken: string | null;
  try {
    ({ accessToken: replacementAccessToken } = await getMetaAdAccountTokens(supabase, accountId));
  } catch (tokenError) {
    return refusal('load the Meta Ads token', tokenError, 'Your Meta Ads sign-in could not be loaded. Reconnect it in Connections.');
  }
  if (!replacementAccessToken) return { error: 'Meta Ads account is not connected.' };
  const adAccount = { access_token: replacementAccessToken };

  const audit = { accountId, userId: user.id, actionId: action.id };
  const details = { campaignId: campaign.id, replacementAdId: replacement.id, metaAdId: replacement.meta_ad_id };
  try {
    await logOptimisationAuditEvent(supabase, { ...audit, operationType: 'optimisation_replacement_activate_attempt', details });
  } catch (auditError) {
    return refusal('record who is switching on', auditError, 'The ad was not switched on. Please try again.');
  }

  try {
    await setMetaObjectStatus(replacement.meta_ad_id, adAccount.access_token, 'ACTIVE');
  } catch (metaError) {
    const message = metaError instanceof Error ? metaError.message : String(metaError);
    await logOptimisationAuditEventBestEffort(supabase, {
      ...audit,
      operationType: 'optimisation_replacement_activate_failed',
      details: { ...details, error: message },
    });
    logger.error('could not switch on a replacement ad', toLoggableError(metaError));
    return { error: metaRefusal(metaError, 'Meta did not switch the ad on. Check Ads Manager before trying again.') };
  }

  const { error: updateError } = await supabase
    .from('ads')
    .update({ status: 'ACTIVE', meta_status: 'ACTIVE' })
    .eq('id', replacement.id);

  if (updateError) {
    // Meta is already delivering it; say so rather than implying nothing happened.
    logger.error('replacement ad live but not recorded', toLoggableError(updateError));
    const message = 'The ad is now live on Meta, but the app could not record that. Check Ads Manager.';
    await logOptimisationAuditEventBestEffort(supabase, {
      ...audit,
      operationType: 'optimisation_replacement_activate_failed',
      details: { ...details, error: message },
    });
    return { error: message };
  }

  await logOptimisationAuditEventBestEffort(supabase, { ...audit, operationType: 'optimisation_replacement_activated', details });
  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${campaign.id}`);
  return { success: true };
}

/**
 * Marks a campaign as a controlled test (or ends one). While marked, the optimiser proposes no
 * copy rewrites for it and none can be applied or switched on.
 */
export async function setCampaignControlledTest(
  campaignId: string,
  enabled: boolean,
): Promise<{ success?: boolean; error?: string }> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();

  const { data, error } = await supabase
    .from('meta_campaigns')
    .update({ controlled_test: enabled })
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .is('archived_at', null)
    .select('id')
    .maybeSingle<{ id: string }>();

  if (error) return refusal('change the controlled test', error, 'The controlled test was not changed. Please try again.');
  if (!data) return { error: 'Campaign not found.' };

  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${campaignId}`);
  return { success: true };
}

function parseCopyProposal(payload: Record<string, unknown> | null): CopyProposal | null {
  const proposed = payload?.proposed;
  if (!proposed || typeof proposed !== 'object') return null;
  const record = proposed as Record<string, unknown>;
  const headline = normaliseText(record.headline, 40);
  const primaryText = normaliseText(record.primaryText, 300);
  const description = normaliseText(record.description, 25);
  if (!headline || !primaryText || !description) return null;
  return {
    name: normaliseText(record.name, 120) || 'Booking-focused rewrite',
    headline,
    primaryText,
    description,
    cta: parseCta(record.cta),
    angle: normaliseText(record.angle, 80) || 'Booking intent',
  };
}

function rewriteProposalProblems(
  proposal: Pick<CopyProposal, 'headline' | 'primaryText' | 'description'>,
  campaign: { name?: string | null; source_snapshot?: Record<string, unknown> | null },
): string[] {
  const eventName = campaign.source_snapshot?.eventName;
  return findRewriteCopyProblems(proposal, {
    campaignName: campaign.name,
    publicNames: [typeof eventName === 'string' ? eventName : null],
  });
}

function normaliseText(value: unknown, max: number) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function parseCta(value: unknown): CtaType {
  const candidate = typeof value === 'string' ? value : 'BOOK_NOW';
  return ['LEARN_MORE', 'SIGN_UP', 'GET_QUOTE', 'BOOK_NOW', 'CONTACT_US', 'SUBSCRIBE'].includes(candidate)
    ? candidate as CtaType
    : 'BOOK_NOW';
}

async function markRecommendationApplied(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  actionId: string,
  { replacementAdId }: { replacementAdId: string | null },
) {
  await supabase
    .from('meta_optimisation_actions')
    .update({
      status: 'applied',
      applied_at: new Date().toISOString(),
      replacement_ad_id: replacementAdId,
      error: null,
    })
    .eq('id', actionId);
}

async function failRecommendation(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  actionId: string,
  error: string,
): Promise<{ error: string }> {
  await supabase
    .from('meta_optimisation_actions')
    .update({ status: 'failed', error })
    .eq('id', actionId);
  return { error };
}

async function skipRecommendation(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  actionId: string,
  error: string,
): Promise<{ error: string }> {
  await supabase
    .from('meta_optimisation_actions')
    .update({ status: 'skipped', error })
    .eq('id', actionId);
  revalidatePath('/campaigns');
  return { error };
}

// ---------------------------------------------------------------------------
// deleteCampaign
// ---------------------------------------------------------------------------

/**
 * Removes a campaign. One that reached Meta is stopped there first and then hidden; see
 * removeCampaign. Owners only. Never held back by billing: it stops spend.
 */
export async function deleteCampaign(
  campaignId: string,
): Promise<{ success: true } | { error: string }> {
  const ctx = await requireFeatureContext('paidAds');
  const refused = await refusePaidAction(ctx, { owner: true });
  if (refused) return { error: refused };

  const result = await removeCampaign(createServiceSupabaseClient(), ctx.accountId, campaignId);
  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${campaignId}`);
  return result;
}

/**
 * Form-action wrappers for use in client components.
 * Server actions that return values can't be passed to <form action={}> directly.
 */

export async function syncPerformanceFormAction() {
  await syncCampaignDashboardPerformance();
}

export async function runOptimiserFormAction() {
  await runCampaignDashboardOptimisation();
}

export async function applyOptimisationRecommendationFormAction(formData: FormData) {
  const actionId = String(formData.get('actionId') ?? '');
  if (actionId) {
    await applyOptimisationRecommendation(actionId);
  }
}

// ---------------------------------------------------------------------------
// DB → TypeScript mappers
// ---------------------------------------------------------------------------

interface CampaignDbRow {
  id: string;
  account_id: string;
  meta_campaign_id: string | null;
  name: string;
  objective: string;
  problem_brief: string;
  ai_rationale: string | null;
  budget_type: string;
  budget_amount: number;
  start_date: string;
  end_date: string | null;
  status: string;
  meta_status: string | null;
  publish_error: string | null;
  special_ad_category: string;
  campaign_kind: string | null;
  source_type: string | null;
  source_id: string | null;
  destination_url: string | null;
  geo_radius_miles: number | null;
  audience_mode: string | null;
  audience_interest_keywords: string[] | null;
  resolved_interests: unknown;
  source_snapshot: Record<string, unknown> | null;
  quality_score: number | string | null;
  quality_status: string | null;
  quality_issues: Record<string, unknown>[] | null;
  audience_strategy: Record<string, unknown> | null;
  /** Absent until migration 20260922160000 is applied. */
  controlled_test?: boolean | null;
  metrics_spend: number | string | null;
  metrics_impressions: number | null;
  metrics_reach: number | null;
  metrics_clicks: number | null;
  metrics_reactions: number | null;
  metrics_comments: number | null;
  metrics_shares: number | null;
  metrics_ctr: number | string | null;
  metrics_cpc: number | string | null;
  metrics_conversions: number | string | null;
  metrics_cost_per_conversion: number | string | null;
  metrics_conversion_rate: number | string | null;
  last_synced_at: string | null;
  created_at: string;
  archived_at?: string | null;
}

interface AdDbRow {
  id: string;
  adset_id: string;
  meta_ad_id: string | null;
  meta_creative_id: string | null;
  name: string;
  headline: string;
  primary_text: string;
  description: string;
  cta: string;
  angle: string | null;
  creative_format: string | null;
  creative_variant_key: string | null;
  utm_content_key: string | null;
  media_asset_id: string | null;
  creative_brief: string | null;
  preview_url: string | null;
  meta_status: string | null;
  metrics_spend: number | string | null;
  metrics_impressions: number | null;
  metrics_reach: number | null;
  metrics_clicks: number | null;
  metrics_reactions: number | null;
  metrics_comments: number | null;
  metrics_shares: number | null;
  metrics_ctr: number | string | null;
  metrics_cpc: number | string | null;
  metrics_conversions: number | string | null;
  metrics_cost_per_conversion: number | string | null;
  metrics_conversion_rate: number | string | null;
  last_synced_at: string | null;
  status: string;
  created_at: string;
}

interface AdSetDbRow {
  id: string;
  campaign_id: string;
  meta_adset_id: string | null;
  name: string;
  phase_start: string | null;
  phase_end: string | null;
  targeting: object;
  placements: object | string;
  budget_amount: number | null;
  optimisation_goal: string;
  bid_strategy: string;
  adset_media_asset_id: string | null;
  adset_image_url: string | null;
  ads_stop_time: string | null;
  ads_start_time: string | null;
  service_key: string | null;
  decision_stage: string | null;
  budget_weight: number | string | null;
  meta_status: string | null;
  metrics_spend: number | string | null;
  metrics_impressions: number | null;
  metrics_reach: number | null;
  metrics_clicks: number | null;
  metrics_reactions: number | null;
  metrics_comments: number | null;
  metrics_shares: number | null;
  metrics_ctr: number | string | null;
  metrics_cpc: number | string | null;
  metrics_conversions: number | string | null;
  metrics_cost_per_conversion: number | string | null;
  metrics_conversion_rate: number | string | null;
  last_synced_at: string | null;
  status: string;
  created_at: string;
  ads?: AdDbRow[];
}

interface CampaignDbRowWithTree extends CampaignDbRow {
  ad_sets?: AdSetDbRow[];
}

interface OptimisationActionCampaignRef {
  name?: string | null;
  status?: string | null;
  meta_status?: string | null;
  end_date?: string | null;
  source_snapshot?: Record<string, unknown> | null;
  controlled_test?: boolean | null;
  archived_at?: string | null;
}

interface OptimisationActionDbRow {
  id: string;
  run_id: string;
  campaign_id: string;
  adset_id: string | null;
  ad_id: string | null;
  action_type: string;
  reason: string;
  status: string;
  severity: string | null;
  error: string | null;
  metrics_snapshot: Record<string, unknown> | null;
  recommendation_payload: Record<string, unknown> | null;
  replacement_ad_id: string | null;
  applied_at: string | null;
  created_at: string;
  meta_campaigns?: OptimisationActionCampaignRef | OptimisationActionCampaignRef[] | null;
  ad_sets?: { name?: string | null } | Array<{ name?: string | null }> | null;
  ads?: { name?: string | null } | Array<{ name?: string | null }> | null;
  replacement?: { status?: string | null } | Array<{ status?: string | null }> | null;
}

function dbRowToAd(row: AdDbRow): Ad {
  return {
    id: row.id,
    adsetId: row.adset_id,
    metaAdId: row.meta_ad_id,
    metaCreativeId: row.meta_creative_id,
    name: row.name,
    headline: row.headline,
    primaryText: row.primary_text,
    description: row.description,
    cta: row.cta as CtaType,
    angle: row.angle ?? null,
    creativeFormat: row.creative_format as Ad['creativeFormat'],
    creativeVariantKey: row.creative_variant_key ?? null,
    utmContentKey: row.utm_content_key ?? null,
    mediaAssetId: row.media_asset_id,
    creativeBrief: row.creative_brief,
    previewUrl: row.preview_url,
    metaStatus: row.meta_status,
    performance: dbRowToPerformance(row),
    lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at) : null,
    status: row.status as AdStatus,
    createdAt: new Date(row.created_at),
  };
}

function dbRowToAdSet(row: AdSetDbRow): AdSet {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    metaAdsetId: row.meta_adset_id,
    name: row.name,
    phaseLabel: null,
    phaseStart: row.phase_start,
    phaseEnd: row.phase_end,
    targeting: row.targeting as AdSet['targeting'],
    placements: row.placements as AdSet['placements'],
    budgetAmount: row.budget_amount,
    optimisationGoal: row.optimisation_goal,
    bidStrategy: row.bid_strategy,
    adsetMediaAssetId: row.adset_media_asset_id ?? null,
    adsetImageUrl: row.adset_image_url ?? null,
    adsStopTime: row.ads_stop_time ?? null,
    adsStartTime: row.ads_start_time ?? null,
    serviceKey: row.service_key ? row.service_key as AdSet['serviceKey'] : null,
    decisionStage: row.decision_stage ? row.decision_stage as AdSet['decisionStage'] : null,
    budgetWeight: row.budget_weight === null || row.budget_weight === undefined
      ? null
      : Number(row.budget_weight),
    metaStatus: row.meta_status,
    performance: dbRowToPerformance(row),
    lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at) : null,
    status: row.status as AdSetStatus,
    createdAt: new Date(row.created_at),
    ads: row.ads?.map(dbRowToAd),
  };
}

function dbRowToCampaign(row: CampaignDbRow): Campaign {
  return {
    id: row.id,
    accountId: row.account_id,
    metaCampaignId: row.meta_campaign_id,
    name: row.name,
    objective: row.objective as CampaignObjective,
    problemBrief: row.problem_brief,
    aiRationale: row.ai_rationale,
    budgetType: row.budget_type as BudgetType,
    budgetAmount: Number(row.budget_amount),
    startDate: row.start_date,
    endDate: row.end_date,
    status: row.status as CampaignStatus,
    metaStatus: row.meta_status,
    publishError: row.publish_error ?? null,
    archivedAt: row.archived_at ? new Date(row.archived_at) : null,
    specialAdCategory: row.special_ad_category as SpecialAdCategory,
    campaignKind: (row.campaign_kind ?? 'event') as PaidCampaignKind,
    sourceType: row.source_type,
    sourceId: row.source_id,
    destinationUrl: row.destination_url,
    geoRadiusMiles: validateGeoRadiusMiles(row.geo_radius_miles ?? 3),
    audienceMode: row.audience_mode ? validateAudienceMode(row.audience_mode) : 'local_only',
    audienceInterestKeywords: normaliseAudienceKeywords(row.audience_interest_keywords ?? []),
    resolvedInterests: normaliseResolvedInterests(row.resolved_interests),
    sourceSnapshot: row.source_snapshot ?? null,
    qualityScore: row.quality_score === null || row.quality_score === undefined ? null : Number(row.quality_score),
    qualityStatus: (row.quality_status ?? null) as Campaign['qualityStatus'],
    qualityIssues: Array.isArray(row.quality_issues) ? row.quality_issues : [],
    audienceStrategy: row.audience_strategy ?? null,
    // Undefined until the controlled_test migration is applied, so the page can hide the toggle.
    controlledTest: typeof row.controlled_test === 'boolean' ? row.controlled_test : undefined,
    // meta_campaigns has no campaign_type/auto_confirm columns; campaignType mirrors the kind
    // and autoConfirm is always false (recurring paid campaigns are not modelled on this table).
    campaignType: row.campaign_kind ?? null,
    autoConfirm: false,
    performance: dbRowToPerformance(row),
    lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at) : null,
    createdAt: new Date(row.created_at),
  };
}

function dbRowToPerformance(row: {
  metrics_spend: number | string | null;
  metrics_impressions: number | null;
  metrics_reach: number | null;
  metrics_clicks: number | null;
  metrics_reactions?: number | null;
  metrics_comments?: number | null;
  metrics_shares?: number | null;
  metrics_ctr: number | string | null;
  metrics_cpc: number | string | null;
  metrics_conversions?: number | string | null;
  metrics_cost_per_conversion?: number | string | null;
  metrics_conversion_rate?: number | string | null;
}): CampaignPerformanceMetrics {
  const conversions = Number(row.metrics_conversions ?? 0);
  const spend = Number(row.metrics_spend ?? 0);
  const impressions = Number(row.metrics_impressions ?? 0);
  const clicks = Number(row.metrics_clicks ?? 0);
  return {
    spend,
    impressions,
    reach: Number(row.metrics_reach ?? 0),
    clicks,
    reactions: Number(row.metrics_reactions ?? 0),
    comments: Number(row.metrics_comments ?? 0),
    shares: Number(row.metrics_shares ?? 0),
    // Worked out here from the stored counts, so every row uses the same definition.
    ctr: linkCtr(clicks, impressions),
    cpc: linkCpc(spend, clicks),
    conversions,
    metaConversions: conversions,
    firstPartyBookings: 0,
    firstPartyBookingValue: 0,
    blendedBookings: conversions,
    blendedBookingValue: 0,
    costPerConversion: costPerBooking(spend, conversions),
    conversionRate: bookingRate(conversions, clicks),
  };
}

function dbRowToCampaignWithTree(row: CampaignDbRowWithTree): Campaign {
  const campaign = dbRowToCampaign(row);
  campaign.adSets = row.ad_sets?.map(dbRowToAdSet);
  return campaign;
}

function dbRowToOptimisationActionSummary(row: OptimisationActionDbRow): OptimisationActionSummary {
  return {
    id: row.id,
    runId: row.run_id,
    campaignId: row.campaign_id,
    campaignName: nestedName(row.meta_campaigns),
    adSetId: row.adset_id,
    adSetName: nestedName(row.ad_sets),
    adId: row.ad_id,
    adName: nestedName(row.ads),
    actionType: row.action_type as OptimisationActionSummary['actionType'],
    reason: row.reason,
    status: row.status as OptimisationActionSummary['status'],
    severity: (row.severity ?? 'info') as OptimisationActionSummary['severity'],
    error: row.error,
    metricsSnapshot: row.metrics_snapshot ?? {},
    recommendationPayload: row.recommendation_payload ?? {},
    copyProblems: plannedRewriteCopyProblems(row),
    campaignControlledTest: firstNested(row.meta_campaigns)?.controlled_test === true,
    replacementAdId: row.replacement_ad_id ?? null,
    replacementAdStatus: replacementAdStatus(row),
    appliedAt: row.applied_at ? new Date(row.applied_at) : null,
    createdAt: new Date(row.created_at),
  };
}

function replacementAdStatus(row: OptimisationActionDbRow): AdStatus | null {
  const status = firstNested(row.replacement)?.status;
  return status === 'DRAFT' || status === 'ACTIVE' || status === 'PAUSED' ? status : null;
}

/** Why a planned rewrite cannot be applied, so the UI can say so instead of offering Approve. */
function plannedRewriteCopyProblems(row: OptimisationActionDbRow): string[] {
  if (row.action_type !== 'copy_rewrite' || row.status !== 'planned') return [];
  const proposal = parseCopyProposal(row.recommendation_payload);
  const campaign = firstNested(row.meta_campaigns);
  if (!proposal || !campaign) return [];
  return rewriteProposalProblems(proposal, campaign);
}

function isOptimisationActionForFinishedCampaign(row: OptimisationActionDbRow): boolean {
  const campaign = firstNested(row.meta_campaigns);
  if (!campaign) return false;
  if (campaign.archived_at) return true;

  const status = campaign.status?.trim().toUpperCase() ?? null;
  const metaStatus = campaign.meta_status?.trim().toUpperCase() ?? null;
  if (status === 'ARCHIVED' || status === 'COMPLETED' || metaStatus === 'ARCHIVED' || metaStatus === 'DELETED') return true;
  if (!campaign.end_date || status === 'DRAFT') return false;

  return campaign.end_date < londonDay();
}

function isMissingOptimisationRecommendationSchemaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; message?: unknown };
  if (record.code !== '42703') return false;
  const message = typeof record.message === 'string' ? record.message : '';
  return /\b(severity|recommendation_payload|replacement_ad_id)\b/.test(message);
}

function nestedName(value: OptimisationActionDbRow['meta_campaigns']): string | null {
  const candidate = firstNested(value);
  return typeof candidate?.name === 'string' ? candidate.name : null;
}

function firstNested<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}
