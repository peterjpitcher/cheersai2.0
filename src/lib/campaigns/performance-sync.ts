import { DateTime } from 'luxon';

import { isOnAtMeta } from '@/lib/campaigns/dashboard';
import { isMetaObjectMissing } from '@/lib/campaigns/meta-state';
import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import { fetchMetaObjectInsights, readMetaBudget, type CampaignInsights } from '@/lib/meta/marketing';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { isSchemaMissingErrorWithWarning } from '@/lib/supabase/errors';
import { noLivePublishFilter } from '@/lib/campaigns/publish-lock';
import { DEFAULT_TIMEZONE } from '@/lib/constants';

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

interface SyncAdRow {
  id: string;
  meta_ad_id: string | null;
}

interface SyncAdSetRow {
  id: string;
  meta_adset_id: string | null;
  ads?: SyncAdRow[];
}

interface SyncCampaignRow {
  id: string;
  account_id: string;
  meta_campaign_id: string | null;
  status: string | null;
  campaign_kind?: string | null;
  start_date: string;
  end_date: string | null;
  ad_sets?: SyncAdSetRow[];
}

interface SyncAdAccountRow {
  token_expires_at: string | null;
}

export interface CampaignPerformanceSyncResult {
  campaignSynced: boolean;
  adSetsSynced: number;
  adsSynced: number;
  /** Ad sets and ads that could not be read or saved; the rest were still synced. */
  failed: number;
}

export async function syncMetaCampaignPerformance(
  campaignId: string,
  options?: {
    accountId?: string;
    supabase?: SupabaseClientLike;
  },
): Promise<CampaignPerformanceSyncResult> {
  const supabase = options?.supabase ?? createServiceSupabaseClient();
  let campaignQuery = supabase
    .from('meta_campaigns')
    .select('id, account_id, meta_campaign_id, status, campaign_kind, start_date, end_date, ad_sets(id, meta_adset_id, ads(id, meta_ad_id))')
    .eq('id', campaignId)
    .is('archived_at', null);

  if (options?.accountId) {
    campaignQuery = campaignQuery.eq('account_id', options.accountId);
  }

  const { data: campaign, error: campaignError } = await campaignQuery.maybeSingle<SyncCampaignRow>();

  if (campaignError) {
    throw new Error(campaignError.message);
  }
  if (!campaign) {
    throw new Error('Campaign not found.');
  }
  if (!campaign.meta_campaign_id) {
    throw new Error('Publish this campaign before syncing performance.');
  }

  const { data: adAccountRow, error: adAccountError } = await supabase
    .from('meta_ad_accounts')
    .select('token_expires_at')
    .eq('account_id', campaign.account_id)
    .single<SyncAdAccountRow>();

  if (adAccountError) {
    throw new Error(adAccountError.message);
  }
  const { accessToken } = await getMetaAdAccountTokens(supabase, campaign.account_id);
  const adAccount = adAccountRow && accessToken ? { ...adAccountRow, access_token: accessToken } : null;
  if (!adAccount?.access_token) {
    throw new Error('Meta Ads account not connected. Please reconnect in Connections.');
  }
  if (adAccount.token_expires_at && new Date(adAccount.token_expires_at) < new Date()) {
    throw new Error('Your Meta Ads token has expired. Please reconnect your Meta Ads account in Connections.');
  }

  const dateRange = buildInsightsDateRange(campaign.start_date, campaign.end_date);
  const syncedAt = new Date().toISOString();
  // Europe/London calendar day this sync is captured for; one history row per ad per day.
  const capturedOn = DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate() ?? syncedAt.slice(0, 10);
  const campaignInsights = await fetchMetaObjectInsights(campaign.meta_campaign_id, adAccount.access_token, dateRange);

  await updateCampaignMetrics(supabase, campaign, campaignInsights, syncedAt);
  const status = await followMetaCampaignStatus(supabase, campaign, campaignInsights.status);

  let adSetsSynced = 0;
  let adsSynced = 0;
  let failed = 0;
  // One ad set or ad that cannot be read must not leave every later one with old figures.
  // Something deleted on Meta is skipped without counting: it will never be readable again.
  const objectFailed = (kind: string, id: string, error: unknown) => {
    if (!isMetaObjectMissing(error)) failed++;
    console.error(`[performance-sync] failed to sync ${kind} ${id}; sync continues`, error);
  };
  // WF-2: the history table is advisory (fatigue detection); one failed append must
  // never abort the rest of the nightly sync. Log the first failure only.
  let historyAppendFailureLogged = false;
  const adSets = Array.isArray(campaign.ad_sets) ? campaign.ad_sets : [];

  for (const adSet of adSets) {
    if (adSet.meta_adset_id) {
      try {
        const adSetInsights = await fetchMetaObjectInsights(adSet.meta_adset_id, adAccount.access_token, dateRange);
        await updatePerformanceMetrics(supabase, 'ad_sets', adSet.id, adSetInsights, syncedAt);
        adSetsSynced++;
      } catch (error) {
        objectFailed('ad set', adSet.id, error);
      }
    }

    const ads = Array.isArray(adSet.ads) ? adSet.ads : [];
    for (const ad of ads) {
      if (!ad.meta_ad_id) continue;
      try {
        const adInsights = await fetchMetaObjectInsights(ad.meta_ad_id, adAccount.access_token, dateRange);
        await updatePerformanceMetrics(supabase, 'ads', ad.id, adInsights, syncedAt);
        const historyError = await appendAdMetricsHistory(supabase, campaign.account_id, ad.id, adInsights, capturedOn);
        if (historyError && !historyAppendFailureLogged) {
          historyAppendFailureLogged = true;
          if (!isSchemaMissingErrorWithWarning(historyError, 'performance-sync ad_metrics_history append')) {
            console.error('[performance-sync] failed to append ad metrics history; sync continues', historyError);
          }
        }
        adsSynced++;
      } catch (error) {
        objectFailed('ad', ad.id, error);
      }
    }
  }

  await settleEndedCampaign(supabase, { ...campaign, status }, adAccount.access_token, failed === 0);

  return {
    campaignSynced: true,
    adSetsSynced,
    adsSynced,
    failed,
  };
}

/**
 * A light look at a Completed campaign, which the sync no longer visits. It only reads from
 * Meta. One that Meta has on, and that has spent since it was completed or has an end date
 * still to come there, needs attention.
 */
export async function checkCompletedCampaign(campaignId: string, supabase: SupabaseClientLike): Promise<void> {
  const { data: campaign, error } = await supabase
    .from('meta_campaigns')
    .select('id, account_id, meta_campaign_id, campaign_kind, last_synced_at, ad_sets(meta_adset_id)')
    .eq('id', campaignId)
    .is('archived_at', null)
    .maybeSingle<{
      id: string;
      account_id: string;
      meta_campaign_id: string;
      campaign_kind: string | null;
      last_synced_at: string;
      ad_sets?: Array<{ meta_adset_id: string | null }>;
    }>();
  if (error) throw new Error(error.message);
  if (!campaign) return;

  const { accessToken } = await getMetaAdAccountTokens(supabase, campaign.account_id);
  if (!accessToken) throw new Error('Meta Ads account not connected.');

  const day = (at: DateTime) => at.setZone(DEFAULT_TIMEZONE).toISODate() as string;
  // The last sync is the one that completed it.
  const now = await fetchMetaObjectInsights(campaign.meta_campaign_id, accessToken, {
    since: day(DateTime.fromISO(campaign.last_synced_at)),
    until: day(DateTime.now()),
  });
  // The same reading of "on" as the screen: running with issues is still running.
  if (!isOnAtMeta(now.effectiveStatus ?? now.status)) return;

  let stillToRun = false;
  if (!(now.spend > 0)) {
    for (const { meta_adset_id: adSetId } of campaign.ad_sets ?? []) {
      if (!adSetId) continue;
      const { endTime } = await readMetaBudget(adSetId, accessToken, 'adset');
      stillToRun ||= Boolean(endTime) && Date.parse(endTime as string) > Date.now();
    }
    if (!stillToRun) return;
  }

  const { error: saveError } = await supabase
    .from('meta_campaigns')
    .update({
      status: 'NEEDS_ATTENTION',
      publish_error: 'Meta has this finished campaign switched on again. Press Pause campaign, or check Ads Manager.',
    })
    .eq('id', campaign.id)
    .eq('account_id', campaign.account_id)
    .eq('status', 'COMPLETED')
    .is('archived_at', null)
    .or(noLivePublishFilter());
  if (saveError) throw new Error(saveError.message);
}

/** Days after the end date before a campaign is Completed, so late bookings are still counted. */
const COMPLETE_AFTER_DAYS = 7;

/**
 * Deal with a campaign whose end date has passed in the brand's time zone. One that is still
 * on and has spent since then needs attention: Meta does not agree that it has ended (the
 * dates were changed in Ads Manager, say). Otherwise, a week on, it is Completed. A food booking campaign
 * gains new weeks, so neither applies to it.
 */
async function settleEndedCampaign(
  supabase: SupabaseClientLike,
  campaign: SyncCampaignRow,
  accessToken: string,
  allSynced: boolean,
) {
  if (campaign.status !== 'ACTIVE' && campaign.status !== 'PAUSED') return;
  if (!campaign.end_date || campaign.campaign_kind === 'food_booking' || !campaign.meta_campaign_id) return;

  // No time zone is more than a day from UTC, so a later end date cannot have passed anywhere.
  const latestToday = DateTime.utc().plus({ days: 1 }).toISODate();
  if (!latestToday || campaign.end_date > latestToday) return;

  const { data: brand, error: brandError } = await supabase
    .from('accounts')
    .select('timezone')
    .eq('id', campaign.account_id)
    .maybeSingle<{ timezone: string | null }>();
  if (brandError) throw new Error(brandError.message);

  const today = DateTime.now().setZone(brand?.timezone || DEFAULT_TIMEZONE).toISODate();
  if (!today || campaign.end_date >= today) return;

  const ended = DateTime.fromISO(campaign.end_date);
  const dayAfterEnd = ended.plus({ days: 1 }).toISODate();
  if (!dayAfterEnd) return;
  const since = await fetchMetaObjectInsights(campaign.meta_campaign_id, accessToken, { since: dayAfterEnd, until: today });

  let patch: Record<string, unknown>;
  // Only while it still reads as on. Once paused, money already spent is history, and flagging
  // it every night would stop the campaign ever finishing.
  if (since.spend > 0 && campaign.status === 'ACTIVE') {
    patch = {
      status: 'NEEDS_ATTENTION',
      publish_error: 'Meta reports spend after the end date. Press Pause campaign, or check the dates in Ads Manager.',
    };
  } else if (allSynced && (ended.plus({ days: COMPLETE_AFTER_DAYS }).toISODate() ?? today) < today) {
    patch = { status: 'COMPLETED' };
  } else {
    return;
  }

  // Only while nothing has touched it: an extension changes the end date, anything else the status.
  const { error } = await supabase
    .from('meta_campaigns')
    .update(patch)
    .eq('id', campaign.id)
    .eq('account_id', campaign.account_id)
    .eq('status', campaign.status)
    .eq('end_date', campaign.end_date)
    .is('archived_at', null)
    .or(noLivePublishFilter());
  if (error) throw new Error(error.message);
}

/**
 * The status the app should hold for a campaign Meta reports as `metaStatus`, or null to leave
 * it as it is. Without this, a campaign paused or switched back on in Ads Manager keeps its old
 * status for good: the campaign page and list show it, and the optimiser works only on ACTIVE
 * campaigns. Only a move between ACTIVE and PAUSED is followed; anything else Meta reports
 * (ARCHIVED, DELETED) stays in meta_status, which the dashboard already reads first.
 */
export function statusFollowingMeta(
  appStatus: string | null | undefined,
  metaStatus: string | null | undefined,
): 'ACTIVE' | 'PAUSED' | null {
  const meta = metaStatus?.trim().toUpperCase();
  if (appStatus === 'ACTIVE' && meta === 'PAUSED') return 'PAUSED';
  if (appStatus === 'PAUSED' && meta === 'ACTIVE') return 'ACTIVE';
  return null;
}

async function followMetaCampaignStatus(
  supabase: SupabaseClientLike,
  campaign: Pick<SyncCampaignRow, 'id' | 'account_id' | 'status'>,
  metaStatus: string,
): Promise<string | null> {
  const next = statusFollowingMeta(campaign.status, metaStatus);
  if (!next || !campaign.status) return campaign.status;

  // Only while the row still holds the status read above, so a pause or resume made in the
  // app during this sync is never overwritten. Scoped to the brand: the service-role client
  // bypasses RLS.
  const { error } = await supabase
    .from('meta_campaigns')
    .update({ status: next })
    .eq('id', campaign.id)
    .eq('account_id', campaign.account_id)
    .eq('status', campaign.status)
    .is('archived_at', null)
    .or(noLivePublishFilter());
  if (error) {
    throw new Error(error.message);
  }
  console.info('[performance-sync] campaign status now follows Meta', {
    campaignId: campaign.id,
    from: campaign.status,
    to: next,
  });
  return next;
}

/**
 * The campaign's own figures carry meta_status, which the screen reads, so they are written
 * only if nothing has changed the campaign since it was loaded.
 */
async function updateCampaignMetrics(
  supabase: SupabaseClientLike,
  campaign: Pick<SyncCampaignRow, 'id' | 'account_id' | 'status'>,
  insights: CampaignInsights,
  syncedAt: string,
) {
  const { error } = await supabase
    .from('meta_campaigns')
    .update(buildMetricsUpdate(insights, syncedAt))
    .eq('id', campaign.id)
    .eq('account_id', campaign.account_id)
    .eq('status', campaign.status ?? 'DRAFT')
    .or(noLivePublishFilter());
  if (error) {
    throw new Error(error.message);
  }
}

async function updatePerformanceMetrics(
  supabase: SupabaseClientLike,
  table: 'ad_sets' | 'ads',
  id: string,
  insights: CampaignInsights,
  syncedAt: string,
) {
  const { error } = await supabase
    .from(table)
    .update(buildMetricsUpdate(insights, syncedAt))
    .eq('id', id);

  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Append (idempotently per ad/day) today's delivery snapshot to the
 * `ad_metrics_history` time-series that powers creative-fatigue detection.
 * Re-running a sync on the same London day overwrites that day's row rather
 * than duplicating it.
 *
 * Best-effort (WF-2): returns the error instead of throwing so the caller can
 * log once and keep syncing the remaining ads.
 */
async function appendAdMetricsHistory(
  supabase: SupabaseClientLike,
  accountId: string,
  adId: string,
  insights: CampaignInsights,
  capturedOn: string,
): Promise<unknown | null> {
  try {
    const { error } = await supabase
      .from('ad_metrics_history')
      .upsert(
        {
          account_id: accountId,
          ad_id: adId,
          captured_on: capturedOn,
          impressions: insights.impressions,
          clicks: insights.clicks,
          ctr: insights.ctr,
          frequency: insights.reach > 0 ? insights.impressions / insights.reach : null,
          spend: insights.spend,
        },
        { onConflict: 'ad_id,captured_on' },
      );

    return error ?? null;
  } catch (error) {
    return error;
  }
}

function buildMetricsUpdate(insights: CampaignInsights, syncedAt: string) {
  return {
    // What Meta is doing, not only how the object is set.
    meta_status: insights.effectiveStatus ?? insights.status,
    metrics_spend: insights.spend,
    metrics_impressions: insights.impressions,
    metrics_reach: insights.reach,
    metrics_clicks: insights.clicks,
    metrics_reactions: insights.reactions,
    metrics_comments: insights.comments,
    metrics_shares: insights.shares,
    metrics_ctr: insights.ctr,
    metrics_cpc: insights.cpc,
    metrics_conversions: insights.conversions,
    metrics_cost_per_conversion: insights.costPerConversion,
    metrics_conversion_rate: insights.conversionRate,
    last_synced_at: syncedAt,
  };
}

function buildInsightsDateRange(startDate: string, endDate: string | null): { since: string; until: string } {
  const today = new Date().toISOString().slice(0, 10);
  const until = endDate && endDate < today ? endDate : today;

  return {
    since: startDate <= until ? startDate : until,
    until,
  };
}
