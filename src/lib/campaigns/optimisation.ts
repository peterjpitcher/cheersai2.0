import { z } from 'zod';
import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import { checkManagementBaseUrl } from '@/lib/management-app/base-url';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { readChunked, readAll } from '@/lib/supabase/paged';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import {
  campaignWindowStart,
  isInCampaignWindow,
  linkCpc,
  linkCtr,
  londonDay,
} from '@/lib/campaigns/figures';
import { utmContentMatchesAd } from '@/lib/campaigns/ad-attribution';
import { detectCreativeFatigue, type AdMetricsHistoryRow } from '@/lib/campaigns/creative-fatigue';
import { headlineStatesAConcreteFact } from '@/lib/campaigns/generate';
import {
  GENERIC_URGENCY_PHRASES,
  REWRITE_HEADLINE_MAX,
  REWRITE_PRIMARY_TEXT_MAX,
  WALK_IN_PATTERN,
  findBannedPhrase,
  findRewriteCopyProblems,
} from '@/lib/campaigns/rewrite-copy';
import { readStoredConnection } from '@/lib/management-app/stored-key';

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

export type MetaOptimisationMode = 'apply' | 'dry_run' | 'recommend';
export type MetaOptimisationActionStatus = 'planned' | 'applied' | 'skipped' | 'failed';
export type MetaOptimisationActionType =
  | 'pause_ad'
  | 'tracking_issue'
  | 'copy_rewrite'
  | 'creative_fatigue'
  | 'budget_adjust';
export type MetaOptimisationSeverity = 'info' | 'warning' | 'critical';

const logger = createLogger('optimisation');

const TRACKABLE_BOOKING_HOSTS = new Set(['the-anchor.pub', 'www.the-anchor.pub']);
const TRACKABLE_SHORT_LINK_HOSTS = new Set(['l.the-anchor.pub', 'vip-club.uk', 'www.vip-club.uk']);
const PAY_ON_ARRIVAL_PATTERN = /\b(no payment now|pay.{0,40}(arrival|night|door)|cash.{0,30}(arrival|night|door))\b/i;
const TEXT_DATE_PATTERN = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|sept|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;
const BOOKING_INTENT_PATTERN = /\b(book|booking|reserve|reserved|ticket|tickets|seat|seats|table|tables|secure|spot|spots|purchase|buy)\b/i;
// First person plural, per the ads playbook; added to evergreen rewrites that lack a booking ask.
const EVERGREEN_BOOKING_LINE = "Book your table online and we'll have it ready for you.";
const MIN_PAUSE_SPEND_WITH_SIBLING_BOOKING = 12;
const MIN_PAUSE_CLICKS_WITH_SIBLING_BOOKING = 30;
const MIN_LOW_CTR_IMPRESSIONS = 1000;
const MIN_LOW_CTR_SPEND = 10;
const LOW_CTR_THRESHOLD = 0.45;

export interface OptimisationAdRow {
  id: string;
  meta_ad_id: string | null;
  name: string;
  headline: string;
  primary_text: string;
  description: string;
  cta: string;
  angle: string | null;
  utm_content_key?: string | null;
  media_asset_id?: string | null;
  status: string;
  meta_status: string | null;
  metrics_spend: number | string | null;
  metrics_impressions: number | string | null;
  metrics_clicks: number | string | null;
  metrics_ctr: number | string | null;
  metrics_cpc: number | string | null;
  metrics_conversions: number | string | null;
  metrics_cost_per_conversion: number | string | null;
  metrics_conversion_rate: number | string | null;
  last_synced_at: string | null;
}

export interface OptimisationAdSetRow {
  id: string;
  meta_adset_id: string | null;
  name: string;
  status: string;
  meta_status: string | null;
  last_synced_at: string | null;
  ads?: OptimisationAdRow[];
}

export interface OptimisationCampaignRow {
  id: string;
  account_id: string;
  meta_campaign_id: string | null;
  name: string;
  problem_brief?: string | null;
  destination_url?: string | null;
  source_type?: string | null;
  source_id?: string | null;
  source_snapshot?: Record<string, unknown> | null;
  campaign_kind?: string | null;
  /** A running A/B or message test: no copy rewrites. Absent until migration 20260922160000. */
  controlled_test?: boolean | null;
  start_date?: string | null;
  end_date?: string | null;
  status: string;
  meta_status: string | null;
  metrics_spend?: number | string | null;
  metrics_impressions?: number | string | null;
  metrics_clicks?: number | string | null;
  metrics_ctr?: number | string | null;
  metrics_cpc?: number | string | null;
  metrics_conversions?: number | string | null;
  last_synced_at: string | null;
  ad_sets?: OptimisationAdSetRow[];
}

interface OptimisationAdAccountRow {
  access_token: string | null;
  token_expires_at: string | null;
  meta_pixel_id?: string | null;
  conversion_event_name?: string | null;
  conversion_optimisation_enabled?: boolean | null;
  conversions_api_access_token?: string | null;
}

const managementBookingConversionSchema = z.object({
  booking_id: z.string().uuid(),
  event_id: z.string().uuid(),
  occurred_at: z.string().datetime({ offset: true }),
  booking_type: z.enum(['event', 'table']).optional(),
  tickets: z.number().int().positive().optional(),
  event_slug: z.string().nullable().optional(),
  short_code: z.string().nullable().optional(),
  gclid: z.string().nullable().optional(),
});

export interface BookingConversionEventForOptimisation {
  booking_id: string;
  booking_type: string;
  event_id: string | null;
  event_slug: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  fbclid: string | null;
  gclid: string | null;
  short_code: string | null;
  value?: number | string | null;
  meta_consent_granted?: boolean | null;
  occurred_at: string;
}

export interface BlendedBookingSignal {
  campaignId: string;
  metaBookings: number;
  firstPartyBookings: number;
  firstPartyBookingValue: number;
  blendedBookings: number;
  blendedBookingValue: number;
  adBookings: Record<string, number>;
  adBookingValue: Record<string, number>;
  adSetBookings: Record<string, number>;
  adSetBookingValue: Record<string, number>;
  trackingMismatch: boolean;
}

export interface OptimisationDecision {
  campaignId: string;
  adSetId: string | null;
  adId: string | null;
  metaObjectId: string | null;
  actionType: MetaOptimisationActionType;
  severity: MetaOptimisationSeverity;
  reason: string;
  metricsSnapshot: Record<string, unknown>;
  recommendationPayload: Record<string, unknown>;
}

export interface MetaCampaignOptimisationResult {
  runId: string;
  evaluatedAdSets: number;
  plannedActions: number;
  appliedActions: number;
  failedActions: number;
  /** Decisions that could not be persisted to meta_optimisation_actions (WF-4). */
  failedActionInserts: number;
}

interface RunMetaCampaignOptimisationOptions {
  accountId: string;
  mode?: MetaOptimisationMode;
  supabase?: SupabaseClientLike;
}

export async function runMetaCampaignOptimisation({
  accountId,
  mode = 'recommend',
  supabase: providedSupabase,
}: RunMetaCampaignOptimisationOptions): Promise<MetaCampaignOptimisationResult> {
  const supabase = providedSupabase ?? createServiceSupabaseClient();
  const startedAt = new Date().toISOString();
  const { data: runRow, error: runError } = await supabase
    .from('meta_optimisation_runs')
    .insert({
      account_id: accountId,
      mode,
      status: 'running',
      started_at: startedAt,
      summary: {},
    })
    .select('id')
    .single<{ id: string }>();

  if (runError || !runRow) {
    throw new Error(runError?.message ?? 'Could not start Meta optimisation run.');
  }

  const runId = runRow.id;

  try {
    const { data: adAccountRow, error: adAccountError } = await supabase
      .from('meta_ad_accounts')
      .select('token_expires_at, meta_pixel_id, conversion_event_name, conversion_optimisation_enabled')
      .eq('account_id', accountId)
      .single<Omit<OptimisationAdAccountRow, 'access_token' | 'conversions_api_access_token'>>();

    if (adAccountError) throw new Error(adAccountError.message);
    const adAccountTokens = adAccountRow ? await getMetaAdAccountTokens(supabase, accountId) : null;
    const adAccount: OptimisationAdAccountRow | null = adAccountRow && adAccountTokens
      ? {
        ...adAccountRow,
        access_token: adAccountTokens.accessToken,
        conversions_api_access_token: adAccountTokens.conversionsApiToken,
      }
      : null;
    if (!adAccount?.access_token) {
      throw new Error('Meta Ads account not connected.');
    }
    if (adAccount.token_expires_at && new Date(adAccount.token_expires_at) < new Date()) {
      throw new Error('Meta Ads token has expired.');
    }

    const { data: campaigns, error: campaignsError } = await supabase
      .from('meta_campaigns')
      .select(
        [
          // '*' rather than a column list so runs keep working whether or not the
          // controlled_test migration (20260922160000) has been applied yet.
          '*',
          'ad_sets(id, meta_adset_id, name, status, meta_status, last_synced_at, ads(id, meta_ad_id, name, headline, primary_text, description, cta, angle, utm_content_key, media_asset_id, status, meta_status, metrics_spend, metrics_impressions, metrics_clicks, metrics_ctr, metrics_cpc, metrics_conversions, metrics_cost_per_conversion, metrics_conversion_rate, last_synced_at))',
        ].join(', '),
      )
      .eq('account_id', accountId)
      .is('archived_at', null)
      .eq('status', 'ACTIVE')
      .not('meta_campaign_id', 'is', null);

    if (campaignsError) throw new Error(campaignsError.message);

    const allCampaigns = (Array.isArray(campaigns) ? (campaigns as unknown as OptimisationCampaignRow[]) : [])
      .map(withLinkClickRates);
    const openCampaigns = allCampaigns.filter((campaign) => !hasCampaignFinished(campaign));
    const bookingSignals = await loadBlendedBookingSignals(supabase, accountId, openCampaigns);
    const fatigueHistory = await loadAdMetricsHistory(supabase, accountId, openCampaigns);
    const { decisions: rawDecisions, evaluatedAdSets } = evaluateCampaignOptimisation(openCampaigns, {
      bookingSignals,
      adAccount,
      fatigueHistory: fatigueHistory ?? undefined,
    });
    const decisions = await reconcileRecommendations({
      supabase,
      accountId,
      decisions: rawDecisions,
      openCampaignIds: new Set(openCampaigns.map((campaign) => campaign.id)),
      fatigueChecked: fatigueHistory !== null,
    });

    const appliedActions = 0;
    const failedActions = 0;
    // WF-4: surface insert failures (e.g. a stale action_type CHECK constraint)
    // instead of silently reporting a successful run with no recorded actions.
    let failedActionInserts = 0;

    for (const decision of decisions) {
      const { error: insertError } = await supabase
        .from('meta_optimisation_actions')
        .insert({
          run_id: runId,
          account_id: accountId,
          campaign_id: decision.campaignId,
          adset_id: decision.adSetId,
          ad_id: decision.adId,
          meta_object_id: decision.metaObjectId,
          action_type: decision.actionType,
          reason: decision.reason,
          metrics_snapshot: decision.metricsSnapshot,
          recommendation_payload: decision.recommendationPayload,
          severity: decision.severity,
          status: 'planned' satisfies MetaOptimisationActionStatus,
          error: null,
          applied_at: null,
        });

      if (insertError) {
        failedActionInserts++;
        logger.error('failed to record optimisation action', toLoggableError(insertError));
      }
    }

    const result: MetaCampaignOptimisationResult = {
      runId,
      evaluatedAdSets,
      plannedActions: decisions.length,
      appliedActions,
      failedActions,
      failedActionInserts,
    };

    await supabase
      .from('meta_optimisation_runs')
      .update({
        status: 'completed',
        summary: result,
        finished_at: new Date().toISOString(),
      })
      .eq('id', runId);

    return result;
  } catch (error) {
    await supabase
      .from('meta_optimisation_runs')
      .update({
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
        finished_at: new Date().toISOString(),
      })
      .eq('id', runId);
    throw error;
  }
}

export function evaluateCampaignOptimisation(
  campaigns: OptimisationCampaignRow[],
  options?: {
    bookingSignals?: Map<string, BlendedBookingSignal>;
    adAccount?: Pick<OptimisationAdAccountRow, 'meta_pixel_id' | 'conversion_event_name' | 'conversion_optimisation_enabled' | 'conversions_api_access_token'> | null;
    fatigueHistory?: Map<string, AdMetricsHistoryRow[]>;
  },
): {
  decisions: OptimisationDecision[];
  evaluatedAdSets: number;
} {
  const decisions: OptimisationDecision[] = [];
  let evaluatedAdSets = 0;

  for (const campaign of campaigns) {
    if (hasCampaignFinished(campaign)) continue;
    if (!isActiveObject(campaign) || !campaign.meta_campaign_id) continue;

    const bookingSignal = options?.bookingSignals?.get(campaign.id) ?? defaultBookingSignal(campaign);
    decisions.push(...evaluateCampaignDiagnostics(campaign, bookingSignal, options?.adAccount ?? null));

    const adSets = Array.isArray(campaign.ad_sets) ? campaign.ad_sets : [];
    for (const adSet of adSets) {
      if (!isActiveObject(adSet) || !adSet.meta_adset_id || !adSet.last_synced_at) continue;

      const activeAds = (Array.isArray(adSet.ads) ? adSet.ads : [])
        .filter((ad) => isActiveObject(ad) && Boolean(ad.meta_ad_id) && Boolean(ad.last_synced_at));

      // Creative fatigue is per-ad and independent of the sibling-count pause rule.
      if (options?.fatigueHistory) {
        decisions.push(...evaluateCreativeFatigue(campaign, adSet, activeAds, options.fatigueHistory));
      }

      if (activeAds.length < 2) continue;
      evaluatedAdSets++;

      const adSetDecisions = evaluateAdSetOptimisation(campaign, adSet, activeAds, bookingSignal);
      let remainingActiveAds = activeAds.length;
      for (const decision of adSetDecisions) {
        if (remainingActiveAds <= 1) break;
        decisions.push(decision);
        remainingActiveAds--;
      }
    }

    decisions.push(...evaluateCopyRewriteRecommendations(campaign, adSets, bookingSignal));
  }

  return { decisions: dedupeDecisions(decisions), evaluatedAdSets };
}

/**
 * Per-ad creative-fatigue pass. Emits a `creative_fatigue` warning when the ad's
 * `ad_metrics_history` shows over-serving or CTR decay. This is advisory only —
 * it never produces a pause action.
 */
export function evaluateCreativeFatigue(
  campaign: Pick<OptimisationCampaignRow, 'id' | 'name'>,
  adSet: Pick<OptimisationAdSetRow, 'id' | 'name'>,
  activeAds: OptimisationAdRow[],
  fatigueHistory: Map<string, AdMetricsHistoryRow[]>,
): OptimisationDecision[] {
  const decisions: OptimisationDecision[] = [];

  for (const ad of activeAds) {
    const history = fatigueHistory.get(ad.id);
    if (!history || history.length === 0) continue;

    const result = detectCreativeFatigue(history);
    if (!result.fatigued) continue;

    decisions.push(buildCreativeFatigueDecision({
      campaign,
      adSet,
      ad,
      reason: result.reason ?? 'Creative fatigue detected from recent delivery history.',
    }));
  }

  return decisions;
}

export function evaluateAdSetOptimisation(
  campaign: Pick<OptimisationCampaignRow, 'id' | 'name'>,
  adSet: Pick<OptimisationAdSetRow, 'id' | 'name'>,
  activeAds: OptimisationAdRow[],
  bookingSignal?: BlendedBookingSignal,
): OptimisationDecision[] {
  if (activeAds.length < 2) return [];

  // R5/R8: if the campaign has first-party bookings we cannot tie to a specific ad (e.g.
  // management-app fallback bookings with no utm_content), we don't know which ad earned them —
  // never pause an ad on the basis of a campaign-level booking it might have produced.
  if (hasUnattributedFirstPartyBookings(bookingSignal)) return [];

  const adsWithBookings = activeAds.filter((ad) => adHasTrackedBooking(ad, bookingSignal));
  if (adsWithBookings.length > 0) {
    return activeAds
      .filter((ad) => {
        if (adHasTrackedBooking(ad, bookingSignal)) return false;
        return metric(ad.metrics_spend) >= MIN_PAUSE_SPEND_WITH_SIBLING_BOOKING ||
          metric(ad.metrics_clicks) >= MIN_PAUSE_CLICKS_WITH_SIBLING_BOOKING;
      })
      .map((ad) => buildPauseDecision({
        campaign,
        adSet,
        ad,
        bookingSignal,
        reason:
          'Recommended pause: this ad has no tracked bookings after stronger spend/click evidence while a sibling ad in the same ad set has bookings.',
      }));
  }

  const candidates = activeAds
    .filter((ad) => {
      if (adHasTrackedBooking(ad, bookingSignal)) return false;
      if (metric(ad.metrics_impressions) < MIN_LOW_CTR_IMPRESSIONS) return false;
      if (metric(ad.metrics_spend) < MIN_LOW_CTR_SPEND) return false;
      if (metric(ad.metrics_ctr) >= LOW_CTR_THRESHOLD) return false;
      return hasMateriallyStrongerSibling(ad, activeAds);
    })
    .sort((a, b) => {
      const ctrDelta = metric(a.metrics_ctr) - metric(b.metrics_ctr);
      if (ctrDelta !== 0) return ctrDelta;
      return metric(b.metrics_spend) - metric(a.metrics_spend);
    });

  const loser = candidates[0];
  if (!loser) return [];

  return [
    buildPauseDecision({
      campaign,
      adSet,
      ad: loser,
      bookingSignal,
      reason:
        `Recommended pause: this ad has at least ${MIN_LOW_CTR_IMPRESSIONS} impressions, meaningful spend, CTR below ${LOW_CTR_THRESHOLD}%, and a sibling ad is materially stronger.`,
    }),
  ];
}

export function buildBlendedBookingSignals(
  campaigns: OptimisationCampaignRow[],
  bookingEvents: BookingConversionEventForOptimisation[],
): Map<string, BlendedBookingSignal> {
  const signals = new Map<string, BlendedBookingSignal>();

  // R9: attribute each booking event to exactly ONE owning campaign — the most specific match,
  // with a deterministic id tiebreak — so a booking shared by several active campaigns (e.g. a
  // warm and a cold push on the same event) is not double-counted against each of them.
  // One booking can be reported twice. The first record of it is the one counted.
  const seen = new Set<string>();
  const events = bookingEvents.filter((event) => {
    if (!event.booking_id) return true;
    if (seen.has(event.booking_id)) return false;
    seen.add(event.booking_id);
    return true;
  });

  const ownerByEvent = events.map((event) => {
    let ownerId: string | null = null;
    let ownerScore = 0;
    for (const campaign of campaigns) {
      // Never on Meta, so none of its ads can have brought a booking.
      if (!campaign.meta_campaign_id) continue;
      // The same window the campaign's spend covers, so cost per booking compares like with like.
      const window = { startDate: campaign.start_date, endDate: campaign.end_date, lastSyncedAt: campaign.last_synced_at };
      if (!isInCampaignWindow(event.occurred_at, window)) continue;
      const score = bookingEventMatchSpecificity(event, campaign);
      if (score === 0) continue;
      if (score > ownerScore || (score === ownerScore && (ownerId === null || campaign.id < ownerId))) {
        ownerScore = score;
        ownerId = campaign.id;
      }
    }
    return ownerId;
  });

  for (const campaign of campaigns) {
    const metaBookings = metric(campaign.metrics_conversions);
    const matchedEvents = events.filter((_event, index) => ownerByEvent[index] === campaign.id);
    const adBookings: Record<string, number> = {};
    const adBookingValue: Record<string, number> = {};
    const adSetBookings: Record<string, number> = {};
    const adSetBookingValue: Record<string, number> = {};
    // Bookings we can tie to one of THIS campaign's ads (utm_content → ad) AND that
    // carried marketing consent — i.e. bookings Meta genuinely should have counted.
    // Only these justify the "Meta reports zero conversions" tracking-mismatch alert;
    // organic, non-attributed, or non-consented bookings can never appear in Meta and
    // must not raise a false "fix your CAPI attribution" flag.
    let attributableBookings = 0;

    for (const event of matchedEvents) {
      const eventValue = metric(event.value);
      const attributed = findAttributedAd(campaign, event.utm_content);
      if (!attributed) continue;

      if (event.meta_consent_granted === true) {
        attributableBookings += 1;
      }

      adBookings[attributed.ad.id] = (adBookings[attributed.ad.id] ?? 0) + 1;
      adBookingValue[attributed.ad.id] = (adBookingValue[attributed.ad.id] ?? 0) + eventValue;
      adSetBookings[attributed.adSet.id] = (adSetBookings[attributed.adSet.id] ?? 0) + 1;
      adSetBookingValue[attributed.adSet.id] = (adSetBookingValue[attributed.adSet.id] ?? 0) + eventValue;
    }

    const firstPartyBookings = matchedEvents.length;
    const firstPartyBookingValue = matchedEvents.reduce((sum, event) => sum + metric(event.value), 0);
    signals.set(campaign.id, {
      campaignId: campaign.id,
      metaBookings,
      firstPartyBookings,
      firstPartyBookingValue,
      blendedBookings: Math.max(metaBookings, firstPartyBookings),
      blendedBookingValue: firstPartyBookingValue,
      adBookings,
      adBookingValue,
      adSetBookings,
      adSetBookingValue,
      trackingMismatch: metaBookings === 0 && attributableBookings > 0,
    });
  }

  return signals;
}

function evaluateCampaignDiagnostics(
  campaign: OptimisationCampaignRow,
  bookingSignal: BlendedBookingSignal,
  adAccount: Pick<OptimisationAdAccountRow, 'meta_pixel_id' | 'conversion_event_name' | 'conversion_optimisation_enabled' | 'conversions_api_access_token'> | null,
) {
  const decisions: OptimisationDecision[] = [];

  if (!campaign.last_synced_at) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'warning',
      reason: 'Performance has not synced yet, so copy and booking decisions may be based on incomplete data.',
      category: 'stale_sync',
      bookingSignal,
    }));
  }

  if (isStaleSync(campaign.last_synced_at)) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'warning',
      reason: 'Performance data is more than 36 hours old. Sync performance before judging whether the copy is working.',
      category: 'stale_sync',
      bookingSignal,
    }));
  }

  if (!campaign.destination_url) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'critical',
      reason: 'This campaign has no paid CTA URL, so clicks may not be going to a booking page.',
      category: 'missing_destination',
      bookingSignal,
    }));
  } else if (!isValidUrl(campaign.destination_url)) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'critical',
      reason: 'The paid CTA URL is not a valid URL. Fix the destination before spending more.',
      category: 'invalid_destination',
      bookingSignal,
    }));
  } else if (!isTrackableBookingDestination(campaign)) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'warning',
      reason: 'The paid CTA URL does not look like a trackable booking destination, so bookings may not be attributed.',
      category: 'untrackable_destination',
      bookingSignal,
    }));
  }

  if (adAccount?.conversion_optimisation_enabled === false) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'critical',
      reason: 'Meta conversion optimisation is disabled for this ad account, so campaigns may optimise for clicks instead of bookings.',
      category: 'conversion_optimisation_disabled',
      bookingSignal,
    }));
  }

  if (adAccount) {
    const pixelId = adAccount.meta_pixel_id?.trim() ?? '';
    if (!pixelId) {
      decisions.push(buildTrackingIssueDecision({
        campaign,
        severity: 'critical',
        reason: 'The ad account is missing the venue Meta pixel. Booking campaigns cannot optimise for purchases until this is configured.',
        category: 'missing_pixel',
        bookingSignal,
      }));
    }

    const eventName = adAccount.conversion_event_name?.trim() || 'Purchase';
    if (eventName.toLowerCase() !== 'purchase') {
      decisions.push(buildTrackingIssueDecision({
        campaign,
        severity: 'warning',
        reason: `The configured Meta conversion event is "${eventName}", but booking attribution expects Purchase.`,
        category: 'conversion_event_mismatch',
        bookingSignal,
      }));
    }

    if (!adAccount.conversions_api_access_token?.trim()) {
      decisions.push(buildTrackingIssueDecision({
        campaign,
        severity: 'warning',
        reason: 'Meta CAPI is not configured, so consented server-side Purchase events cannot be forwarded for stronger attribution.',
        category: 'missing_capi_token',
        bookingSignal,
      }));
    }
  }

  if (bookingSignal.trackingMismatch) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'critical',
      reason: 'A consented booking attributed to one of this campaign\'s ads was recorded, but Meta is reporting zero Purchase conversions. Fix pixel/CAPI attribution before judging ad copy.',
      category: 'meta_first_party_mismatch',
      bookingSignal,
    }));
  }

  if (metric(campaign.metrics_clicks) >= 10 && bookingSignal.firstPartyBookings === 0) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'warning',
      reason: 'The campaign has clicks but no first-party booking records. Check the landing page, booking flow, and booking conversion ingest.',
      category: 'clicks_no_first_party_bookings',
      bookingSignal,
    }));
  }

  if (metric(campaign.metrics_impressions) >= 500 && metric(campaign.metrics_ctr) > 0 && metric(campaign.metrics_ctr) < 0.5) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'info',
      reason: `CTR is ${metric(campaign.metrics_ctr).toFixed(2)}%, so the hook, creative, or audience may not be strong enough.`,
      category: 'low_ctr',
      bookingSignal,
    }));
  }

  if (metric(campaign.metrics_clicks) >= 10 && metric(campaign.metrics_cpc) >= 1) {
    decisions.push(buildTrackingIssueDecision({
      campaign,
      severity: 'info',
      reason: `CPC is £${metric(campaign.metrics_cpc).toFixed(2)} after ${metric(campaign.metrics_clicks)} clicks. Review audience and creative relevance.`,
      category: 'high_cpc',
      bookingSignal,
    }));
  }

  return decisions;
}

function evaluateCopyRewriteRecommendations(
  campaign: OptimisationCampaignRow,
  adSets: OptimisationAdSetRow[],
  bookingSignal: BlendedBookingSignal,
): OptimisationDecision[] {
  // A new ad added mid-test takes over the ad set's delivery and breaks the comparison.
  if (campaign.controlled_test === true) return [];

  const activeAds = adSets.flatMap((adSet) =>
    (adSet.ads ?? [])
      .filter((ad) => isActiveObject(ad))
      .map((ad) => ({ adSet, ad })),
  );

  const criticalCopyFixes = activeAds
    .filter(({ ad }) => hasCriticalCopyMismatch(campaign, ad))
    .map(({ adSet, ad }) => buildCopyRewriteDecision(campaign, adSet, ad, bookingSignal))
    .filter((decision): decision is OptimisationDecision => decision !== null)
    .slice(0, 3);

  if (criticalCopyFixes.length > 0) return criticalCopyFixes;

  if (bookingSignal.blendedBookings > 0) return [];
  if (!hasEnoughSignalForCopyRewrite(campaign, activeAds.map((item) => item.ad))) return [];

  return activeAds
    .filter(({ ad }) => shouldRewriteAdCopy(ad, campaign))
    .sort((left, right) => {
      const leftWeak = hasWeakBookingIntent(left.ad) ? 1 : 0;
      const rightWeak = hasWeakBookingIntent(right.ad) ? 1 : 0;
      if (rightWeak !== leftWeak) return rightWeak - leftWeak;
      return metric(right.ad.metrics_spend) - metric(left.ad.metrics_spend);
    })
    .map(({ adSet, ad }) => buildCopyRewriteDecision(campaign, adSet, ad, bookingSignal))
    .filter((decision): decision is OptimisationDecision => decision !== null)
    .slice(0, 3);
}

function buildPauseDecision(args: {
  campaign: Pick<OptimisationCampaignRow, 'id' | 'name'>;
  adSet: Pick<OptimisationAdSetRow, 'id' | 'name'>;
  ad: OptimisationAdRow;
  bookingSignal?: BlendedBookingSignal;
  reason: string;
}): OptimisationDecision {
  return {
    campaignId: args.campaign.id,
    adSetId: args.adSet.id,
    adId: args.ad.id,
    metaObjectId: args.ad.meta_ad_id ?? null,
    actionType: 'pause_ad',
    severity: 'warning',
    reason: args.reason,
    metricsSnapshot: buildAdMetricsSnapshot(args.campaign, args.adSet, args.ad, args.bookingSignal),
    recommendationPayload: {
      recommendation: 'Review and pause this ad only after confirming a stronger sibling should continue running.',
    },
  };
}

function buildCreativeFatigueDecision(args: {
  campaign: Pick<OptimisationCampaignRow, 'id' | 'name'>;
  adSet: Pick<OptimisationAdSetRow, 'id' | 'name'>;
  ad: OptimisationAdRow;
  reason: string;
}): OptimisationDecision {
  return {
    campaignId: args.campaign.id,
    adSetId: args.adSet.id,
    adId: args.ad.id,
    metaObjectId: args.ad.meta_ad_id ?? null,
    actionType: 'creative_fatigue',
    severity: 'warning',
    reason: args.reason,
    metricsSnapshot: buildAdMetricsSnapshot(args.campaign, args.adSet, args.ad),
    recommendationPayload: {
      recommendation: 'Refresh this ad’s creative or copy; it is being over-served or losing relevance. This is a warning only and does not pause the ad.',
    },
  };
}

function buildTrackingIssueDecision(args: {
  campaign: OptimisationCampaignRow;
  severity: MetaOptimisationSeverity;
  reason: string;
  category: string;
  bookingSignal: BlendedBookingSignal;
}): OptimisationDecision {
  return {
    campaignId: args.campaign.id,
    adSetId: null,
    adId: null,
    metaObjectId: args.campaign.meta_campaign_id,
    actionType: 'tracking_issue',
    severity: args.severity,
    reason: args.reason,
    metricsSnapshot: buildCampaignMetricsSnapshot(args.campaign, args.bookingSignal),
    recommendationPayload: {
      category: args.category,
      bookingSignal: args.bookingSignal,
    },
  };
}

const NO_ISSUES_REWRITE_REASON =
  'Rewrite recommended: the campaign has enough traffic but no tracked bookings, so test clearer booking intent.';

function buildCopyRewriteDecision(
  campaign: OptimisationCampaignRow,
  adSet: OptimisationAdSetRow,
  ad: OptimisationAdRow,
  bookingSignal: BlendedBookingSignal,
): OptimisationDecision | null {
  const proposed = buildBookingFocusedCopy(campaign, ad);
  // No safe public copy means no recommendation, never a fallback to internal text.
  if (!proposed) return null;
  const issues = describeCopyIssues(ad, campaign);
  return {
    campaignId: campaign.id,
    adSetId: adSet.id,
    adId: ad.id,
    metaObjectId: ad.meta_ad_id ?? null,
    actionType: 'copy_rewrite',
    severity: issues.length ? 'warning' : 'info',
    reason: issues.length
      ? `Rewrite recommended: ${issues.join(', ')}.`
      : NO_ISSUES_REWRITE_REASON,
    metricsSnapshot: buildAdMetricsSnapshot(campaign, adSet, ad, bookingSignal),
    recommendationPayload: {
      confidence: calculateRewriteConfidence(ad, campaign),
      current: {
        headline: ad.headline,
        primaryText: ad.primary_text,
        description: ad.description,
        cta: ad.cta,
        angle: ad.angle,
      },
      proposed,
      issues,
      bookingSignal,
    },
  };
}

interface BookingRewriteCopy {
  headline: string;
  primaryText: string;
  description: string;
}

/**
 * Proposed replacement copy, or null when no safe public version exists.
 *
 * Public copy only ever comes from public sources: the imported event name and facts for event
 * campaigns, and the ad's own published headline and primary text for everything else. The
 * campaign name and `problem_brief` are internal (operator labels and notes) and are never used.
 */
function buildBookingFocusedCopy(campaign: OptimisationCampaignRow, ad: OptimisationAdRow) {
  const snapshot = campaign.source_snapshot ?? {};
  const eventName = stringValue(snapshot.eventName);
  const copy = campaign.campaign_kind === 'event'
    ? buildEventBookingCopy(campaign, snapshot, eventName)
    : buildEvergreenBookingCopy(ad);
  if (!copy) return null;

  const problems = findRewriteCopyProblems(copy, { campaignName: campaign.name, publicNames: [eventName] });
  if (problems.length > 0) return null;

  return {
    name: `${ad.name} - booking rewrite`,
    ...copy,
    cta: 'BOOK_NOW',
    angle: 'Booking intent',
  };
}

function buildEventBookingCopy(
  campaign: OptimisationCampaignRow,
  snapshot: Record<string, unknown>,
  eventName: string | null,
): BookingRewriteCopy | null {
  const subject = eventName ? compactEventName(eventName) : '';
  if (!subject) return null;

  const dateLabel = formatEventDateForCopy(snapshot);
  const unitPrice = numericSnapshotValue(snapshot.price_per_seat)
    ?? numericSnapshotValue(snapshot.pricePerSeat)
    ?? numericSnapshotValue(snapshot.price)
    ?? numericSnapshotValue(snapshot.eventPrice);
  const payOnArrival = hasCashOnArrivalContext(campaign);
  const headline = truncateText(`Book ${subject}`, REWRITE_HEADLINE_MAX);
  const hook = truncateText(`Reserve a table for ${subject}${dateLabel ? ` on ${dateLabel}` : ''}.`, 115);
  const detail = truncateText(buildEventCopyDetail(snapshot, unitPrice), 145);
  const reassurance = payOnArrival
    ? `No payment now${unitPrice ? `, pay £${formatPrice(unitPrice)} on arrival` : ', pay on arrival'}.`
    : 'Reserve now so your seats are held.';

  return {
    headline,
    primaryText: truncateText(`${hook}\n\n${detail}\n\n${reassurance}`, REWRITE_PRIMARY_TEXT_MAX),
    description: 'Book your spot',
  };
}

/**
 * Evergreen campaigns have no public subject of their own, so the rewrite keeps the ad's
 * published headline (it must state a concrete fact, per the ads playbook), drops sentences
 * that break the copy rules, and adds a booking ask when none is left. When none of that
 * changes anything there is nothing to test, so no rewrite.
 */
function buildEvergreenBookingCopy(ad: OptimisationAdRow): BookingRewriteCopy | null {
  const headline = ad.headline.trim();
  if (!headline || headline.length > REWRITE_HEADLINE_MAX) return null;
  if (!headlineStatesAConcreteFact(headline, new Set())) return null;

  const original = splitIntoParagraphSentences(ad.primary_text);
  const kept = original
    .map((sentences) => sentences.filter((sentence) => !sentenceBreaksCopyRules(sentence)))
    .filter((sentences) => sentences.length > 0);
  if (kept.length === 0) return null;

  const removedSentences = kept.flat().length !== original.flat().length;
  const needsBookingLine = !BOOKING_INTENT_PATTERN.test(kept.flat().join(' '));
  if (!removedSentences && !needsBookingLine) return null;

  const primaryText = fitPrimaryText(kept, needsBookingLine ? EVERGREEN_BOOKING_LINE : null);
  if (!primaryText || !BOOKING_INTENT_PATTERN.test(primaryText)) return null;

  return { headline, primaryText, description: 'Book now' };
}

function sentenceBreaksCopyRules(sentence: string): boolean {
  return WALK_IN_PATTERN.test(sentence)
    || findBannedPhrase(sentence) !== null
    || /(https?:\/\/|\bwww\.)/i.test(sentence);
}

function splitIntoParagraphSentences(value: string): string[][] {
  return value
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((paragraph) => paragraph.split(/(?<=[.!?])\s+/).map((sentence) => sentence.trim()).filter(Boolean));
}

/** Joins the kept sentences, dropping whole sentences from the end (never cutting one) to fit. */
function fitPrimaryText(paragraphs: string[][], closingLine: string | null): string | null {
  const working = paragraphs.map((sentences) => [...sentences]);
  for (;;) {
    const body = working
      .filter((sentences) => sentences.length > 0)
      .map((sentences) => sentences.join(' '))
      .join('\n\n');
    if (!body) return null;

    const text = closingLine ? `${body}\n\n${closingLine}` : body;
    if (text.length <= REWRITE_PRIMARY_TEXT_MAX) return text;

    let lastIndex = working.length - 1;
    while (working[lastIndex].length === 0) lastIndex--;
    working[lastIndex].pop();
  }
}

function buildCampaignMetricsSnapshot(campaign: OptimisationCampaignRow, bookingSignal?: BlendedBookingSignal) {
  return {
    campaignName: campaign.name,
    spend: metric(campaign.metrics_spend),
    impressions: metric(campaign.metrics_impressions),
    clicks: metric(campaign.metrics_clicks),
    ctr: metric(campaign.metrics_ctr),
    cpc: metric(campaign.metrics_cpc),
    metaBookings: metric(campaign.metrics_conversions),
    firstPartyBookings: bookingSignal?.firstPartyBookings ?? 0,
    firstPartyBookingValue: bookingSignal?.firstPartyBookingValue ?? 0,
    blendedBookings: bookingSignal?.blendedBookings ?? metric(campaign.metrics_conversions),
    blendedBookingValue: bookingSignal?.blendedBookingValue ?? 0,
    lastSyncedAt: campaign.last_synced_at,
  };
}

function buildAdMetricsSnapshot(
  campaign: Pick<OptimisationCampaignRow, 'name'>,
  adSet: Pick<OptimisationAdSetRow, 'id' | 'name'>,
  ad: OptimisationAdRow,
  bookingSignal?: BlendedBookingSignal,
) {
  return {
    campaignName: campaign.name,
    adSetName: adSet.name,
    adName: ad.name,
    spend: metric(ad.metrics_spend),
    impressions: metric(ad.metrics_impressions),
    clicks: metric(ad.metrics_clicks),
    ctr: metric(ad.metrics_ctr),
    cpc: metric(ad.metrics_cpc),
    conversions: metric(ad.metrics_conversions),
    costPerConversion: metric(ad.metrics_cost_per_conversion),
    conversionRate: metric(ad.metrics_conversion_rate),
    firstPartyBookings: bookingSignal?.adBookings[ad.id] ?? 0,
    firstPartyBookingValue: bookingSignal?.adBookingValue[ad.id] ?? 0,
    adSetFirstPartyBookings: bookingSignal?.adSetBookings[adSet.id] ?? 0,
    blendedBookings: Math.max(metric(ad.metrics_conversions), bookingSignal?.adBookings[ad.id] ?? 0),
    lastSyncedAt: ad.last_synced_at,
  };
}

async function loadBlendedBookingSignals(
  supabase: SupabaseClientLike,
  accountId: string,
  campaigns: OptimisationCampaignRow[],
) {
  if (campaigns.length === 0) return new Map<string, BlendedBookingSignal>();

  const since = oldestRelevantDate(campaigns);
  const { data: firstPartyEvents, error } = await readAll<BookingConversionEventForOptimisation>((from, to) =>
    supabase
      .from('booking_conversion_events')
      .select('booking_id, booking_type, event_id, event_slug, utm_campaign, utm_content, fbclid, gclid, short_code, value, meta_consent_granted, occurred_at')
      .eq('account_id', accountId)
      .gte('occurred_at', since)
      .order('occurred_at', { ascending: true })
      .order('booking_id', { ascending: true })
      .range(from, to));

  if (error) {
    throw new Error('Booking conversion data could not be loaded. Optimisation stopped before making recommendations.');
  }

  const managementEvents = await loadManagementBookingConversionEvents(supabase, accountId, campaigns);
    // First-party first: where both report a booking, that record counts (it carries the ad it came from).
  return buildBlendedBookingSignals(campaigns, [...firstPartyEvents, ...managementEvents]);
}

/** Days of ad_metrics_history to load: two 7-day windows plus a small margin. */
const FATIGUE_HISTORY_LOOKBACK_DAYS = 16;

async function loadAdMetricsHistory(
  supabase: SupabaseClientLike,
  accountId: string,
  campaigns: OptimisationCampaignRow[],
): Promise<Map<string, AdMetricsHistoryRow[]> | null> {
  const history = new Map<string, AdMetricsHistoryRow[]>();

  const adIds = Array.from(new Set(
    campaigns.flatMap((campaign) =>
      (campaign.ad_sets ?? []).flatMap((adSet) =>
        (adSet.ads ?? [])
          .filter((ad) => isActiveObject(ad) && Boolean(ad.last_synced_at))
          .map((ad) => ad.id),
      ),
    ),
  ));

  if (adIds.length === 0) return history;

  const since = londonDay(new Date(Date.now() - FATIGUE_HISTORY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000));
  const { data, error } = await readChunked<AdMetricsHistoryDbRow>(adIds, (chunk, from, to) =>
    supabase
      .from('ad_metrics_history')
      .select('ad_id, captured_on, impressions, clicks, ctr, frequency, spend')
      .eq('account_id', accountId)
      .in('ad_id', chunk)
      .gte('captured_on', since)
      .order('ad_id', { ascending: true })
      .order('captured_on', { ascending: true })
      .range(from, to));

  if (error) {
    logger.error('failed to load ad metrics history', toLoggableError(error));
    return null;
  }

  for (const row of data) {
    const adId = stringValue(row.ad_id);
    const capturedOn = stringValue(row.captured_on);
    if (!adId || !capturedOn) continue;

    const rows = history.get(adId) ?? [];
    rows.push({
      adId,
      capturedOn,
      impressions: nullableMetric(row.impressions),
      clicks: nullableMetric(row.clicks),
      // From the stored counts, so rows saved when CTR meant all clicks compare like with like.
      ctr: nullableMetric(row.impressions) ? linkCtr(metric(row.clicks), metric(row.impressions)) : nullableMetric(row.ctr),
      frequency: nullableMetric(row.frequency),
      spend: nullableMetric(row.spend),
    });
    history.set(adId, rows);
  }

  return history;
}

interface AdMetricsHistoryDbRow {
  ad_id?: unknown;
  captured_on?: unknown;
  impressions?: number | string | null;
  clicks?: number | string | null;
  ctr?: number | string | null;
  frequency?: number | string | null;
  spend?: number | string | null;
}

async function loadManagementBookingConversionEvents(
  supabase: SupabaseClientLike,
  accountId: string,
  campaigns: OptimisationCampaignRow[],
): Promise<BookingConversionEventForOptimisation[]> {
  const eventIds = Array.from(new Set(campaigns
    .map((campaign) => stringValue(campaign.source_snapshot?.eventId)
      ?? (campaign.source_type === 'management_event' || campaign.source_type === 'event' || campaign.campaign_kind === 'event'
        ? campaign.source_id
        : null))
    .filter((value): value is string => Boolean(value))));

  if (eventIds.length === 0) return [];

  const { data: connection, error } = await readStoredConnection(supabase, accountId);

  if (error || !connection?.enabled || !connection.apiKey || !connection.baseUrl?.trim()) {
    if (error) throw new Error('Management connection could not be loaded. Optimisation stopped before making recommendations.');
    if (connection?.enabled) throw new Error('Management connection is incomplete. Optimisation stopped before making recommendations.');
    return [];
  }

  const conversions: BookingConversionEventForOptimisation[] = [];
  for (let start = 0; start < eventIds.length; start += 100) {
    conversions.push(...await fetchManagementBookingConversionBatch(
      { baseUrl: connection.baseUrl, apiKey: connection.apiKey },
      eventIds.slice(start, start + 100),
      oldestRelevantDate(campaigns),
    ));
  }
  return conversions;
}

async function fetchManagementBookingConversionBatch(
  connection: { baseUrl: string; apiKey: string },
  eventIds: string[],
  since: string,
): Promise<BookingConversionEventForOptimisation[]> {
  const allowed = checkManagementBaseUrl(connection.baseUrl);
  if (!allowed) {
    throw new Error('Management connection address is not allowed. Optimisation stopped before making recommendations.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  const url = new URL('/api/marketing/event-booking-conversions', allowed.origin);
  url.searchParams.set('event_ids', eventIds.join(','));
  url.searchParams.set('since', since);

  try {
    const response = await fetch(url.toString(), {
      headers: {
        'X-API-Key': connection.apiKey.trim(),
      },
      cache: 'no-store',
      // A redirect would carry the key to an address that was never checked.
      redirect: 'error',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Management booking conversion request failed (HTTP ${response.status}).`);
    }

    const payload = await response.json() as { success?: boolean; data?: { conversions?: unknown } };
    if (payload?.success === false || !Array.isArray(payload?.data?.conversions)) {
      throw new Error('Management booking conversion response was invalid.');
    }
    const rows = z.array(managementBookingConversionSchema).parse(payload.data.conversions);

    return rows
      .map((row): BookingConversionEventForOptimisation => {
        const bookingId = row.booking_id;
        const eventId = row.event_id;
        const occurredAt = row.occurred_at;
        return {
          booking_id: bookingId,
          booking_type: stringValue(row.booking_type) ?? 'event',
          event_id: eventId,
          event_slug: stringValue(row.event_slug),
          utm_campaign: null,
          utm_content: null,
          fbclid: null,
          gclid: stringValue(row.gclid),
          short_code: stringValue(row.short_code),
          value: null,
          occurred_at: occurredAt,
        };
      });
  } catch {
    // Do not persist upstream bodies, URLs or credentials in the run error.
    throw new Error('Management booking conversions are unavailable. Optimisation stopped before making recommendations.');
  } finally {
    clearTimeout(timeout);
  }
}

/** A dismissed recommendation is not raised again for this long. */
const DISMISSED_QUIET_DAYS = 30;

interface RecommendationRow {
  id: string;
  campaign_id: string;
  ad_id: string | null;
  action_type: string;
  reason: string;
  status: string;
  recommendation_payload: Record<string, unknown> | null;
  meta_campaigns?: { status?: string | null; meta_status?: string | null; end_date?: string | null; archived_at?: string | null }
    | Array<{ status?: string | null; meta_status?: string | null; end_date?: string | null; archived_at?: string | null }>
    | null;
}

const RECOMMENDATION_COLUMNS =
  'id, campaign_id, ad_id, action_type, reason, status, recommendation_payload, meta_campaigns(status, meta_status, end_date, archived_at)';

function rowKey(row: RecommendationRow) {
  return recommendationKey({
    campaignId: row.campaign_id,
    adId: row.ad_id,
    actionType: row.action_type as MetaOptimisationActionType,
    reason: row.reason,
  });
}

/**
 * Bring the recommendations still waiting into line with this run, and return only the decisions
 * that are not already there. A waiting one is superseded when this run no longer makes it, when it
 * repeats another, or when its campaign has finished or been removed. Throws if they cannot be
 * read, so a failed read never adds the same advice again.
 */
async function reconcileRecommendations(args: {
  supabase: SupabaseClientLike;
  accountId: string;
  decisions: OptimisationDecision[];
  openCampaignIds: ReadonlySet<string>;
  fatigueChecked: boolean;
}): Promise<OptimisationDecision[]> {
  const { supabase, accountId } = args;
  const now = Date.now();
  const appliedSince = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const dismissedSince = new Date(now - DISMISSED_QUIET_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const read = async (query: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    const { data, error } = await readAll<RecommendationRow>(query);
    if (error) throw new Error('Earlier recommendations could not be loaded. Optimisation stopped before adding new ones.');
    return data;
  };
  const rows = () => supabase.from('meta_optimisation_actions').select(RECOMMENDATION_COLUMNS).eq('account_id', accountId);

  const planned = await read((from, to) =>
    rows().eq('status', 'planned').order('created_at', { ascending: false }).order('id').range(from, to));
  const applied = await read((from, to) =>
    rows().eq('status', 'applied').gte('applied_at', appliedSince).order('id').range(from, to));
  const dismissed = await read((from, to) =>
    rows().eq('status', 'skipped').gte('recommendation_payload->>dismissedAt', dismissedSince).order('id').range(from, to));

  const current = new Set(args.decisions.map(recommendationKey));
  const taken = new Set([...applied, ...dismissed].map(rowKey));

  for (const row of planned) {
    const key = rowKey(row);
    const campaign = Array.isArray(row.meta_campaigns) ? row.meta_campaigns[0] : row.meta_campaigns;
    const over = Boolean(campaign) && (Boolean(campaign?.archived_at) || hasCampaignFinished({
      status: campaign?.status ?? '',
      meta_status: campaign?.meta_status ?? null,
      end_date: campaign?.end_date ?? null,
    }));
    const noLongerMade = args.openCampaignIds.has(row.campaign_id)
      && !current.has(key)
      && (args.fatigueChecked || row.action_type !== 'creative_fatigue');
    if (!over && !noLongerMade && !taken.has(key)) {
      taken.add(key);
      continue;
    }

    const { error } = await supabase
      .from('meta_optimisation_actions')
      .update({
        status: 'skipped',
        recommendation_payload: { ...(row.recommendation_payload ?? {}), supersededAt: new Date(now).toISOString() },
      })
      .eq('id', row.id)
      .eq('account_id', accountId)
      .eq('status', 'planned');
    if (error) throw new Error(error.message);
  }

  return args.decisions.filter((decision) => !taken.has(recommendationKey(decision)));
}

/** CTR and CPC on link clicks, worked out from the stored counts. */
function withLinkClickRates(campaign: OptimisationCampaignRow): OptimisationCampaignRow {
  const rates = <T extends { metrics_spend?: unknown; metrics_impressions?: unknown; metrics_clicks?: unknown }>(row: T) => ({
    ...row,
    ...(row.metrics_impressions === undefined || row.metrics_impressions === null ? {} : {
      metrics_ctr: linkCtr(metric(row.metrics_clicks as number), metric(row.metrics_impressions as number)),
    }),
    ...(row.metrics_spend === undefined || row.metrics_spend === null ? {} : {
      metrics_cpc: linkCpc(metric(row.metrics_spend as number), metric(row.metrics_clicks as number)),
    }),
  });
  return {
    ...rates(campaign),
    ad_sets: (campaign.ad_sets ?? []).map((adSet) => ({ ...adSet, ads: (adSet.ads ?? []).map(rates) })),
  } as OptimisationCampaignRow;
}

export function recommendationKey(decision: Pick<OptimisationDecision, 'campaignId' | 'adId' | 'actionType' | 'reason'>) {
  const identity = `${decision.actionType}:${decision.campaignId}:${decision.adId ?? 'campaign'}`;
  // WF-3: creative_fatigue reasons embed drifting metrics (frequency, CTR %), so a
  // reason-based key re-recorded the same warning every nightly run. Identity alone
  // dedupes it within the lookback window.
  if (decision.actionType === 'creative_fatigue') return identity;
  // tracking_issue reasons for low_ctr/high_cpc embed live metric values (e.g. "CTR is 0.42%",
  // "CPC is £1.03 after 12 clicks") that drift every run, so a raw-reason key never dedupes them.
  // Normalise numbers to a placeholder: the same issue collapses to a stable key while distinct
  // categories (low_ctr vs high_cpc vs no-bookings) stay separate via their non-numeric text.
  let reasonKey = decision.reason;
  if (decision.actionType === 'tracking_issue') reasonKey = reasonKey.replace(/\d+(?:\.\d+)?/g, '#');
  // 'weak CTR' comes and goes with the figures, so a rewrite is known again without it.
  if (decision.actionType === 'copy_rewrite') {
    reasonKey = reasonKey === NO_ISSUES_REWRITE_REASON
      ? ''
      : reasonKey.replace(/(, )?weak CTR/, '').replace('Rewrite recommended: .', '').replace(': , ', ': ');
  }
  return `${identity}:${reasonKey}`;
}

function dedupeDecisions(decisions: OptimisationDecision[]) {
  const seen = new Set<string>();
  return decisions.filter((decision) => {
    const key = recommendationKey(decision);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function defaultBookingSignal(campaign: OptimisationCampaignRow): BlendedBookingSignal {
  const metaBookings = metric(campaign.metrics_conversions);
  return {
    campaignId: campaign.id,
    metaBookings,
    firstPartyBookings: 0,
    firstPartyBookingValue: 0,
    blendedBookings: metaBookings,
    blendedBookingValue: 0,
    adBookings: {},
    adBookingValue: {},
    adSetBookings: {},
    adSetBookingValue: {},
    trackingMismatch: false,
  };
}

function adHasTrackedBooking(ad: OptimisationAdRow, bookingSignal?: BlendedBookingSignal) {
  return metric(ad.metrics_conversions) > 0 || (bookingSignal?.adBookings[ad.id] ?? 0) > 0;
}

/**
 * True when a campaign's first-party bookings exceed what we could attribute to specific ads — i.e.
 * some bookings (e.g. management-app fallback with no utm_content) can't be tied to an ad, so
 * pausing any single ad on the strength of a campaign-level booking would risk killing the earner.
 */
function hasUnattributedFirstPartyBookings(signal?: BlendedBookingSignal): boolean {
  if (!signal) return false;
  const attributed = Object.values(signal.adBookings).reduce((sum, count) => sum + count, 0);
  return signal.firstPartyBookings > attributed;
}

function findAttributedAd(campaign: OptimisationCampaignRow, utmContent: string | null | undefined) {
  if (!utmContent) return null;

  for (const adSet of campaign.ad_sets ?? []) {
    for (const ad of adSet.ads ?? []) {
      if (utmContentMatchesAd(utmContent, ad)) {
        return { adSet, ad };
      }
    }
  }

  return null;
}

function campaignNameCandidates(campaign: OptimisationCampaignRow): Set<string> {
  const snapshot = campaign.source_snapshot ?? {};
  return new Set(
    [
      normaliseComparable(campaign.name),
      normaliseComparable(stringValue(snapshot.utmCampaign)),
      normaliseComparable(utmValue(campaign.destination_url, 'utm_campaign')),
      normaliseComparable(utmValue(stringValue(snapshot.utmDestinationUrl), 'utm_campaign')),
      normaliseComparable(utmValue(stringValue(snapshot.originalDestinationUrl), 'utm_campaign')),
    ].filter(Boolean),
  );
}

function bookingEventMatchesCampaign(
  event: BookingConversionEventForOptimisation,
  campaign: OptimisationCampaignRow,
) {
  const snapshot = campaign.source_snapshot ?? {};
  const campaignEventId = stringValue(snapshot.eventId) ?? campaign.source_id;
  const campaignEventSlug = stringValue(snapshot.eventSlug);

  if (campaignEventId && event.event_id === campaignEventId) return true;
  if (campaignEventSlug && event.event_slug === campaignEventSlug) return true;

  const eventShortCode = normaliseShortCode(event.short_code);
  if (eventShortCode && campaignShortCodeCandidates(campaign).has(eventShortCode)) return true;

  return Boolean(event.utm_campaign && campaignNameCandidates(campaign).has(normaliseComparable(event.utm_campaign)));
}

/**
 * How specifically a booking event ties to THIS campaign, among campaigns it already matches:
 * 4 = utm_content resolves to one of the campaign's ads, 3 = short_code, 2 = utm_campaign/name,
 * 1 = event_id/event_slug, 0 = no match. Used to pick a single owner when several active campaigns
 * match the same event (R9) so one booking is not credited to every campaign that shares an event.
 */
function bookingEventMatchSpecificity(
  event: BookingConversionEventForOptimisation,
  campaign: OptimisationCampaignRow,
): number {
  if (!bookingEventMatchesCampaign(event, campaign)) return 0;
  if (findAttributedAd(campaign, event.utm_content)) return 4;
  const eventShortCode = normaliseShortCode(event.short_code);
  if (eventShortCode && campaignShortCodeCandidates(campaign).has(eventShortCode)) return 3;
  if (event.utm_campaign && campaignNameCandidates(campaign).has(normaliseComparable(event.utm_campaign))) return 2;
  return 1;
}

function hasEnoughSignalForCopyRewrite(campaign: OptimisationCampaignRow, ads: OptimisationAdRow[]) {
  if (metric(campaign.metrics_clicks) >= 10) return true;
  if (metric(campaign.metrics_spend) >= 5) return true;
  return ads.some((ad) => metric(ad.metrics_impressions) >= 500 && metric(ad.metrics_ctr) > 0 && metric(ad.metrics_ctr) < 0.5);
}

function shouldRewriteAdCopy(ad: OptimisationAdRow, campaign: OptimisationCampaignRow) {
  if (metric(ad.metrics_conversions) > 0) return false;
  if (hasCriticalCopyMismatch(campaign, ad)) return true;
  if (hasWeakBookingIntent(ad)) return true;
  if (containsBannedGenericPhrase(`${ad.headline} ${ad.primary_text} ${ad.description}`)) return true;
  return metric(ad.metrics_spend) >= 2 || metric(ad.metrics_clicks) >= 5 || metric(ad.metrics_impressions) >= 500;
}

function describeCopyIssues(ad: OptimisationAdRow, campaign: OptimisationCampaignRow) {
  const issues: string[] = [];
  const text = `${ad.headline} ${ad.primary_text} ${ad.description}`;
  if (hasDateMismatch(campaign, text)) issues.push('date in ad copy does not match the imported event date');
  if (campaign.campaign_kind === 'event' && ad.cta !== 'BOOK_NOW') issues.push('CTA is not BOOK_NOW');
  if (WALK_IN_PATTERN.test(text)) issues.push('walk-ins welcome weakens the reason to reserve');
  if (hasCashOnArrivalContext(campaign) && !PAY_ON_ARRIVAL_PATTERN.test(text)) {
    issues.push('missing no-payment-now/pay-on-arrival reassurance');
  }
  if (hasWeakBookingIntent(ad)) issues.push('no clear booking intent');
  if (containsBannedGenericPhrase(text)) issues.push('generic urgency/adjective wording');
  if (/https?:\/\//i.test(text)) issues.push('raw URL in ad copy');
  if (metric(ad.metrics_ctr) > 0 && metric(ad.metrics_ctr) < 0.5 && metric(ad.metrics_impressions) >= 500) {
    issues.push('weak CTR');
  }
  return issues;
}

function hasCriticalCopyMismatch(campaign: OptimisationCampaignRow, ad: OptimisationAdRow) {
  const text = `${ad.headline} ${ad.primary_text} ${ad.description}`;
  if (hasDateMismatch(campaign, text)) return true;
  if (campaign.campaign_kind === 'event' && ad.cta !== 'BOOK_NOW') return true;
  if (WALK_IN_PATTERN.test(text)) return true;
  return false;
}

function hasWeakBookingIntent(ad: OptimisationAdRow) {
  return !BOOKING_INTENT_PATTERN.test(`${ad.headline} ${ad.primary_text} ${ad.description} ${ad.cta}`);
}

function containsBannedGenericPhrase(value: string) {
  const lower = value.toLowerCase();
  return GENERIC_URGENCY_PHRASES.some((phrase) => lower.includes(phrase));
}

function hasMateriallyStrongerSibling(ad: OptimisationAdRow, siblings: OptimisationAdRow[]): boolean {
  const adCtr = metric(ad.metrics_ctr);
  const adClicks = metric(ad.metrics_clicks);
  return siblings.some((sibling) => {
    if (sibling.id === ad.id) return false;
    const siblingCtr = metric(sibling.metrics_ctr);
    const siblingClicks = metric(sibling.metrics_clicks);
    if (adCtr === 0) {
      return siblingCtr >= 0.5 && siblingClicks >= adClicks + 5;
    }
    return siblingCtr >= adCtr * 2 && siblingClicks >= adClicks + 5;
  });
}

/** Meta's effective status also says things like "with issues"; only these mean not running. */
const NOT_RUNNING = new Set(['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'ARCHIVED', 'DELETED', 'DISAPPROVED']);

function isActiveObject(row: { status: string; meta_status: string | null }): boolean {
  return row.status === 'ACTIVE' && !NOT_RUNNING.has(row.meta_status ?? '');
}

function hasCampaignFinished(
  campaign: Pick<OptimisationCampaignRow, 'status' | 'meta_status' | 'end_date'>,
): boolean {
  const status = campaign.status.trim().toUpperCase();
  const metaStatus = campaign.meta_status?.trim().toUpperCase() ?? null;
  if (status === 'ARCHIVED' || status === 'COMPLETED' || metaStatus === 'ARCHIVED' || metaStatus === 'DELETED') return true;
  if (!campaign.end_date || status === 'DRAFT') return false;
  return campaign.end_date < londonDay();
}

function isStaleSync(value: string | null | undefined): boolean {
  if (!value) return false;
  return Date.now() - new Date(value).getTime() > 36 * 60 * 60 * 1000;
}

function isTrackableBookingDestination(campaign: OptimisationCampaignRow) {
  const snapshot = campaign.source_snapshot ?? {};
  if (snapshot.bookingConversionOptimised === true) return true;
  if (stringValue(snapshot.shortCode)) return true;

  const urls = [
    campaign.destination_url,
    stringValue(snapshot.originalDestinationUrl),
    stringValue(snapshot.utmDestinationUrl),
    stringValue(snapshot.paidCtaUrl),
    stringValue(snapshot.bookingUrl),
    stringValue(snapshot.metaAdsShortLink),
    stringValue(snapshot.metaAdsDestinationUrl),
  ].filter((value): value is string => Boolean(value));

  return urls.some((value) => {
    try {
      const host = new URL(value).hostname.toLowerCase();
      return TRACKABLE_BOOKING_HOSTS.has(host) || TRACKABLE_SHORT_LINK_HOSTS.has(host);
    } catch {
      return false;
    }
  });
}

function campaignShortCodeCandidates(campaign: OptimisationCampaignRow): Set<string> {
  const snapshot = campaign.source_snapshot ?? {};
  return new Set([
    shortCodeFromCandidate(campaign.destination_url),
    shortCodeFromCandidate(stringValue(snapshot.shortCode)),
    shortCodeFromCandidate(stringValue(snapshot.paidCtaUrl)),
    shortCodeFromCandidate(stringValue(snapshot.metaAdsShortLink)),
    shortCodeFromCandidate(stringValue(snapshot.originalDestinationUrl)),
    shortCodeFromCandidate(stringValue(snapshot.utmDestinationUrl)),
    shortCodeFromCandidate(stringValue(snapshot.metaAdsDestinationUrl)),
  ].filter((value): value is string => Boolean(value)));
}

function shortCodeFromCandidate(value: string | null | undefined): string | null {
  const trimmed = stringValue(value);
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    const explicit = parsed.searchParams.get('short_code') ?? parsed.searchParams.get('shortCode');
    if (explicit) return normaliseShortCode(explicit);

    if (TRACKABLE_SHORT_LINK_HOSTS.has(parsed.hostname.toLowerCase())) {
      const firstPathSegment = parsed.pathname.split('/').filter(Boolean)[0];
      return normaliseShortCode(firstPathSegment);
    }

    return null;
  } catch {
    return normaliseShortCode(trimmed);
  }
}

function normaliseShortCode(value: string | null | undefined) {
  return value?.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '') ?? '';
}

function isValidUrl(value: string) {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** The start of the earliest campaign window, so no campaign's bookings are cut short. */
function oldestRelevantDate(campaigns: OptimisationCampaignRow[]) {
  const starts = campaigns
    .map((campaign) => campaignWindowStart(campaign.start_date)?.toMillis())
    .filter((value): value is number => value !== undefined);
  return new Date(starts.length ? Math.min(...starts) : Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
}

function calculateRewriteConfidence(ad: OptimisationAdRow, campaign: OptimisationCampaignRow) {
  let confidence = 0.55;
  if (hasCriticalCopyMismatch(campaign, ad)) confidence += 0.2;
  if (hasWeakBookingIntent(ad)) confidence += 0.15;
  if (metric(ad.metrics_clicks) >= 10 || metric(campaign.metrics_clicks) >= 10) confidence += 0.1;
  if (metric(ad.metrics_spend) >= 5 || metric(campaign.metrics_spend) >= 5) confidence += 0.1;
  if (metric(ad.metrics_ctr) > 0 && metric(ad.metrics_ctr) < 0.5) confidence += 0.05;
  return Math.min(confidence, 0.9);
}

function hasDateMismatch(campaign: OptimisationCampaignRow, text: string) {
  const eventDate = eventDateParts(campaign.source_snapshot ?? {});
  if (!eventDate) return false;

  const dates = extractTextDates(text);
  return dates.some((date) => date.day !== eventDate.day || date.month !== eventDate.month);
}

function extractTextDates(text: string) {
  const dates: Array<{ day: number; month: number }> = [];
  for (const match of text.matchAll(TEXT_DATE_PATTERN)) {
    const day = Number(match[1]);
    const month = monthNumber(match[2]);
    if (Number.isFinite(day) && month) dates.push({ day, month });
  }
  return dates;
}

function eventDateParts(snapshot: Record<string, unknown>) {
  const value = stringValue(snapshot.eventDate) ?? stringValue(snapshot.event_date);
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return {
    day: parsed.getDate(),
    month: parsed.getMonth() + 1,
  };
}

function monthNumber(value: string | undefined) {
  const key = value?.slice(0, 3).toLowerCase();
  if (!key) return null;
  return {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dec: 12,
  }[key] ?? null;
}

function formatEventDateForCopy(snapshot: Record<string, unknown>) {
  const value = stringValue(snapshot.eventDate) ?? stringValue(snapshot.event_date);
  return value ? formatGuestDate(value, { includeYear: false }) : null;
}

function hasCashOnArrivalContext(campaign: OptimisationCampaignRow) {
  const snapshot = campaign.source_snapshot ?? {};
  const mode = stringValue(snapshot.paymentMode) ?? stringValue(snapshot.payment_mode);
  if (mode === 'cash_only') return true;
  const text = `${campaign.problem_brief ?? ''} ${stringValue(snapshot.managementPrompt) ?? ''}`;
  return PAY_ON_ARRIVAL_PATTERN.test(text);
}

function numericSnapshotValue(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function formatPrice(value: number) {
  return value % 1 === 0 ? String(value) : value.toFixed(2);
}

/** Detail line from the imported event facts only; the free-text brief is internal notes. */
function buildEventCopyDetail(snapshot: Record<string, unknown>, unitPrice: number | null) {
  const eventTime = stringValue(snapshot.eventTime)
    ?? stringValue(snapshot.event_time)
    ?? stringValue(snapshot.startTime)
    ?? stringValue(snapshot.start_time);
  const formattedTime = eventTime ? formatDisplayTime(eventTime) : null;

  if (unitPrice !== null && formattedTime) {
    return `£${formatPrice(unitPrice)} per person, starts at ${formattedTime}.`;
  }
  if (unitPrice !== null) {
    return `£${formatPrice(unitPrice)} per person for the event.`;
  }
  if (formattedTime) {
    return `Starts at ${formattedTime}. Booking holds your table.`;
  }
  return 'Booking holds your table for the event.';
}

function formatGuestDate(value: string, options: { includeYear: boolean }) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(options.includeYear ? { year: 'numeric' as const } : {}),
    timeZone: 'Europe/London',
  }).formatToParts(parsed);

  const weekday = parts.find((part) => part.type === 'weekday')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const year = parts.find((part) => part.type === 'year')?.value;
  return [weekday, day, month, options.includeYear ? year : null].filter(Boolean).join(' ');
}

function formatDisplayTime(value: string) {
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return trimmed;

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return trimmed;
  }

  const suffix = hour >= 12 ? 'pm' : 'am';
  const displayHour = hour % 12 || 12;
  return minute === 0 ? `${displayHour}${suffix}` : `${displayHour}:${String(minute).padStart(2, '0')}${suffix}`;
}

function compactEventName(value: string) {
  return value
    .replace(/\s*\|\s*.+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 36)
    .trim();
}

function truncateText(value: string, max: number) {
  if (value.length <= max) return value;
  const sliced = value.slice(0, max - 1).trimEnd();
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? sliced.slice(0, lastSpace) : sliced).trimEnd()}…`;
}

function stringValue(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normaliseComparable(value: string | null | undefined) {
  return value?.toLowerCase().trim().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '') ?? '';
}

function utmValue(value: string | null | undefined, key: string) {
  if (!value) return null;
  try {
    return new URL(value).searchParams.get(key);
  } catch {
    return null;
  }
}

function metric(value: number | string | null | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Like {@link metric} but preserves null/absent values (history rows can be sparse). */
function nullableMetric(value: number | string | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
