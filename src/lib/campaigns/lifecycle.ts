/**
 * Pause, check, resume and edit a campaign that is, or may be, on Meta. Each records what
 * Meta confirmed, never what was asked for. While a change is in flight the row reads
 * NEEDS_ATTENTION, so a run that dies part way is shown as such and counted as able to spend.
 */
import { DateTime } from 'luxon';

import { loadMetaAccess } from '@/lib/campaigns/meta-access';
import { isMetaObjectMissing, stopOnMeta } from '@/lib/campaigns/meta-state';
import { isPublishInProgress, noLivePublishFilter } from '@/lib/campaigns/publish-lock';
import { formatPounds, spendMatches, type SpendTerms } from '@/lib/campaigns/spend';
import { toLondonDateTime, toNextMidnightLondon } from '@/lib/campaigns/time-utils';
import { mustWrite } from '@/lib/campaigns/writes';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import {
  readMetaBudget,
  readMetaObjectStatus,
  setMetaObjectStatus,
  updateMetaBudget,
} from '@/lib/meta/marketing';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;
type Result = { success: true; message?: string } | { error: string };

interface LifecycleAdSet {
  id: string;
  meta_adset_id: string | null;
  budget_amount: number | string | null;
  phase_start: string | null;
  phase_end: string | null;
  ads_stop_time: string | null;
  ads?: Array<{ meta_ad_id: string | null; status: string | null; meta_status: string | null }>;
}

interface LifecycleCampaign {
  id: string;
  meta_campaign_id: string | null;
  status: string;
  campaign_kind: string | null;
  budget_type: string;
  budget_amount: number | string;
  start_date: string;
  end_date: string | null;
  publish_started_at: string | null;
  delivery_schedule?: unknown;
  ad_sets?: LifecycleAdSet[];
}

const UNFINISHED = 'Publishing did not finish. The campaign is paused on Meta: publish again to finish it.';
const BUSY = 'This campaign is being published. Wait a few minutes, then try again.';

async function loadCampaign(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
): Promise<{ campaign: LifecycleCampaign } | { error: string }> {
  const { data, error } = await supabase
    .from('meta_campaigns')
    .select(
      'id, meta_campaign_id, status, campaign_kind, budget_type, budget_amount, start_date, end_date, publish_started_at, delivery_schedule, ad_sets(id, meta_adset_id, budget_amount, phase_start, phase_end, ads_stop_time, ads(meta_ad_id, status, meta_status))',
    )
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .is('archived_at', null)
    .maybeSingle<LifecycleCampaign>();
  if (error) return { error: `Could not load the campaign: ${error.message}` };
  if (!data) return { error: 'Campaign not found.' };
  return { campaign: data };
}

/**
 * Whether publishing finished, so the campaign can simply be switched on and off. A campaign
 * that has run stays finished even if a later replacement ad never reached Meta.
 */
function isFullyBuilt(campaign: LifecycleCampaign): boolean {
  if (['ACTIVE', 'PAUSED', 'COMPLETED'].includes(campaign.status)) return true;
  const adSets = campaign.ad_sets ?? [];
  return (
    adSets.length > 0 &&
    adSets.every(
      (adSet) =>
        Boolean(adSet.meta_adset_id) && (adSet.ads ?? []).every((ad) => Boolean(ad.meta_ad_id)),
    )
  );
}

/**
 * The ads and ad sets this app holds as on. Publishing switches each on separately, so a
 * run cut short can leave some paused while their campaign looks ready.
 */
function childrenToSwitchOn(campaign: LifecycleCampaign, today: string): string[] {
  const gone = ['DELETED', 'ARCHIVED'];
  const adSets = (campaign.ad_sets ?? []).filter((adSet) => !adSet.phase_end || adSet.phase_end >= today);
  return adSets.flatMap((adSet) => [
    ...(adSet.ads ?? [])
      .filter((ad) => ad.meta_ad_id && ad.status === 'ACTIVE' && !gone.includes(ad.meta_status ?? ''))
      .map((ad) => ad.meta_ad_id as string),
    ...(adSet.meta_adset_id ? [adSet.meta_adset_id] : []),
  ]);
}

async function saveCampaign(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  patch: Record<string, unknown>,
  onlyIfStatus?: string,
) {
  let query = supabase.from('meta_campaigns').update(patch).eq('id', campaignId).eq('account_id', accountId);
  if (onlyIfStatus) query = query.eq('status', onlyIfStatus);
  await mustWrite(query.select('id'), 'the campaign');
}

/** After a failed change: stop the campaign, then record whether that could be proved. */
async function stopAfterFailure(
  supabase: SupabaseClientLike,
  accountId: string,
  campaign: LifecycleCampaign,
  accessToken: string,
  adAccountId: string | null,
  problem: string,
): Promise<{ error: string }> {
  const stop = await stopOnMeta(campaign.meta_campaign_id as string, accessToken, adAccountId);
  const message = stop.stopped
    ? `${problem} The campaign has been paused.`
    : `${problem} Meta did not confirm that it is paused, so it may be spending. Press Pause campaign, or check Ads Manager.`;
  try {
    await saveCampaign(supabase, accountId, campaign.id, {
      status: stop.stopped ? 'PAUSED' : 'NEEDS_ATTENTION',
      publish_error: message,
    });
  } catch (error) {
    console.error('[campaigns] Failed to record a failed change', { campaignId: campaign.id, error });
  }
  return { error: message };
}

export async function pauseOnMeta(supabase: SupabaseClientLike, accountId: string, campaignId: string): Promise<Result> {
  const loaded = await loadCampaign(supabase, accountId, campaignId);
  if ('error' in loaded) return loaded;
  const { campaign } = loaded;
  if (!campaign.meta_campaign_id) return { error: 'Campaign has not been published to Meta yet.' };

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;

  const stop = await stopOnMeta(campaign.meta_campaign_id, access.accessToken, access.adAccountId);
  if (!stop.stopped) {
    return { error: `Meta did not confirm the pause, so the campaign may still be spending. ${stop.reason}` };
  }

  const built = isFullyBuilt(campaign);
  try {
    // Clearing the claim also stops a publish still running from switching anything on.
    await saveCampaign(supabase, accountId, campaignId, {
      status: built ? 'PAUSED' : 'DRAFT',
      meta_status: stop.gone ? 'DELETED' : 'PAUSED',
      publish_started_at: null,
      publish_error: built ? null : UNFINISHED,
    });
  } catch (error) {
    console.error('[campaigns] Paused on Meta but not saved', { campaignId, error });
    return { error: 'The campaign is paused on Meta, but that could not be saved here. Press Check on Meta.' };
  }
  return { success: true };
}

export async function checkOnMeta(supabase: SupabaseClientLike, accountId: string, campaignId: string): Promise<Result> {
  const loaded = await loadCampaign(supabase, accountId, campaignId);
  if ('error' in loaded) return loaded;
  const { campaign } = loaded;
  if (!campaign.meta_campaign_id) return { error: 'Campaign has not been published to Meta yet.' };
  if (isPublishInProgress(campaign.publish_started_at)) return { error: BUSY };

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;

  let configured: string;
  let effective: string;
  try {
    const read = await readMetaObjectStatus(campaign.meta_campaign_id, access.accessToken);
    configured = read.status?.toUpperCase() ?? '';
    effective = read.effectiveStatus?.toUpperCase() ?? configured;
  } catch (error) {
    if (!isMetaObjectMissing(error)) {
      return { error: `Meta could not be checked, so nothing was changed. ${error instanceof Error ? error.message : ''}`.trim() };
    }
    // Stopping also proves the "does not exist" answer can be believed.
    const stop = await stopOnMeta(campaign.meta_campaign_id, access.accessToken, access.adAccountId);
    if (!stop.stopped) return { error: `Meta could not be checked, so nothing was changed. ${stop.reason}` };
    configured = 'DELETED';
    effective = 'DELETED';
  }

  const built = isFullyBuilt(campaign);
  let status: string;
  let message: string;
  if (configured === 'ACTIVE') {
    status = built ? 'ACTIVE' : 'NEEDS_ATTENTION';
    message = built ? 'Meta says the campaign is on.' : 'Meta says the campaign is on, but publishing did not finish. Press Pause campaign.';
  } else if (['PAUSED', 'ARCHIVED', 'DELETED'].includes(configured)) {
    status = built ? 'PAUSED' : 'DRAFT';
    message = configured === 'DELETED' ? 'This campaign no longer exists on Meta. You can delete it here.' : 'Meta says the campaign is paused.';
  } else {
    return { error: `Meta reports an unexpected state (${configured || 'none'}), so nothing was changed.` };
  }

  try {
    await saveCampaign(supabase, accountId, campaignId, {
      status,
      meta_status: effective,
      publish_started_at: null,
      publish_error: built ? null : status === 'DRAFT' ? UNFINISHED : message,
    });
  } catch {
    return { error: `${message} That could not be saved here, so check again.` };
  }
  return { success: true, message };
}

/** The pence each Meta object is meant to hold, keyed by Meta id. */
function storedBudgets(campaign: LifecycleCampaign): Array<{ metaId: string; pence: number }> {
  if (campaign.campaign_kind === 'food_booking') {
    return [{ metaId: campaign.meta_campaign_id as string, pence: Math.round(Number(campaign.budget_amount) * 100) }];
  }
  return (campaign.ad_sets ?? [])
    .filter((adSet) => adSet.meta_adset_id && adSet.budget_amount !== null)
    .map((adSet) => ({ metaId: adSet.meta_adset_id as string, pence: Math.round(Number(adSet.budget_amount) * 100) }));
}

function todayInLondon(): string {
  return DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate() as string;
}

export async function resumeOnMeta(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  confirmed: SpendTerms | undefined,
): Promise<Result> {
  const loaded = await loadCampaign(supabase, accountId, campaignId);
  if ('error' in loaded) return loaded;
  const { campaign } = loaded;
  if (campaign.status !== 'PAUSED' || !campaign.meta_campaign_id) return { error: 'Only a paused campaign can be resumed.' };
  if (!spendMatches(confirmed, {
    budgetType: campaign.budget_type,
    budgetAmount: Number(campaign.budget_amount),
    startDate: campaign.start_date,
    endDate: campaign.end_date,
  })) {
    return { error: 'The budget or dates do not match what you confirmed. Refresh the page and try again.' };
  }
  // A food booking campaign gains weeks past its first end date.
  if (campaign.campaign_kind !== 'food_booking' && campaign.end_date && campaign.end_date < todayInLondon()) {
    return { error: 'The end date has passed. Change the end date before resuming.' };
  }

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;

  // What the owner confirmed must be what Meta holds.
  try {
    const field = campaign.budget_type === 'DAILY' ? 'dailyBudgetMinor' : 'lifetimeBudgetMinor';
    const stored = storedBudgets(campaign);
    if (stored.length === 0) {
      return { error: 'The budgets of this campaign are not recorded here, so resume it in Ads Manager.' };
    }
    for (const { metaId, pence } of stored) {
      const held = (await readMetaBudget(metaId, access.accessToken))[field];
      if (held === null) {
        return { error: 'Meta did not say what budget it holds, so the campaign stays paused.' };
      }
      if (held !== pence) {
        return {
          error: `Meta holds a different budget (${formatPounds(held / 100)}) from the one shown here. Save the budget again before resuming.`,
        };
      }
    }
  } catch (error) {
    return { error: `Meta could not be checked, so the campaign stays paused. ${error instanceof Error ? error.message : ''}`.trim() };
  }

  try {
    await saveCampaign(supabase, accountId, campaignId, { status: 'NEEDS_ATTENTION' }, 'PAUSED');
  } catch {
    return { error: 'The campaign changed while it was being resumed. Refresh and try again.' };
  }

  try {
    for (const metaId of childrenToSwitchOn(campaign, todayInLondon())) {
      await setMetaObjectStatus(metaId, access.accessToken, 'ACTIVE');
    }
    await setMetaObjectStatus(campaign.meta_campaign_id, access.accessToken, 'ACTIVE');
    const { status } = await readMetaObjectStatus(campaign.meta_campaign_id, access.accessToken);
    if (status?.toUpperCase() !== 'ACTIVE') throw new Error('Meta did not confirm that it is on.');
    // Only while nobody has paused it in the meantime.
    await saveCampaign(
      supabase,
      accountId,
      campaignId,
      { status: 'ACTIVE', meta_status: 'ACTIVE', publish_error: null },
      'NEEDS_ATTENTION',
    );
  } catch (error) {
    return stopAfterFailure(
      supabase,
      accountId,
      campaign,
      access.accessToken,
      access.adAccountId,
      `The campaign could not be resumed. ${error instanceof Error ? error.message : ''}`.trim(),
    );
  }
  return { success: true };
}

export interface BudgetChange {
  budgetAmount: number;
  endDate: string | null;
}

/**
 * Change the budget, and for an evergreen campaign the end date, on Meta first and then
 * here. Ad set budgets keep the split they already have.
 */
export async function changeBudget(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  change: BudgetChange,
): Promise<Result> {
  const loaded = await loadCampaign(supabase, accountId, campaignId);
  if ('error' in loaded) return loaded;
  const { campaign } = loaded;

  const neverOnMeta = !campaign.meta_campaign_id;
  const onMeta = !neverOnMeta && (campaign.status === 'ACTIVE' || campaign.status === 'PAUSED');
  if (!(neverOnMeta && campaign.status === 'DRAFT') && !onMeta) {
    return { error: 'The budget of this campaign cannot be changed in its current state.' };
  }
  if (isPublishInProgress(campaign.publish_started_at)) return { error: BUSY };

  const newPence = Math.round(Number(change.budgetAmount) * 100);
  const oldPence = Math.round(Number(campaign.budget_amount) * 100);
  if (!Number.isFinite(newPence) || newPence < 100) return { error: 'The budget must be at least £1.' };

  const endDate = change.endDate || null;
  const endChanged = endDate !== campaign.end_date;
  const adSets = campaign.ad_sets ?? [];
  if (endChanged) {
    if (campaign.campaign_kind !== 'evergreen') {
      return { error: 'Only the budget of this kind of campaign can be changed: its dates follow the event or service times.' };
    }
    if (campaign.delivery_schedule) {
      return { error: 'This campaign runs on set days and hours, so its end date cannot be changed here.' };
    }
    if (!endDate || !DateTime.fromISO(endDate).isValid || endDate < todayInLondon() || endDate < campaign.start_date) {
      return { error: 'Choose an end date that is today or later.' };
    }
    if (adSets.some((adSet) => adSet.phase_start && adSet.phase_start > endDate)) {
      return { error: 'That end date is before one of the campaign stages starts.' };
    }
  }

  const food = campaign.campaign_kind === 'food_booking';
  const daily = campaign.budget_type === 'DAILY';
  // A stage that has ended on Meta keeps what it was given: only the rest is changed.
  const today = todayInLondon();
  const ended = (adSet: LifecycleAdSet) => onMeta && Boolean(adSet.phase_end) && (adSet.phase_end as string) < today;
  const spentPence = daily
    ? 0
    : adSets.filter(ended).reduce((sum, adSet) => sum + Math.round(Number(adSet.budget_amount ?? 0) * 100), 0);
  if (!food && (newPence <= spentPence || oldPence <= spentPence)) {
    return { error: `The finished stages already account for ${formatPounds(spentPence / 100)} of this budget.` };
  }
  const plan = adSets.filter((adSet) => !ended(adSet)).map((adSet) => {
    const stored = adSet.budget_amount === null ? null : Math.round(Number(adSet.budget_amount) * 100);
    const budgetPence = stored === null || oldPence <= 0
      ? null
      : Math.floor((stored * (newPence - spentPence)) / (oldPence - spentPence));
    // The stages that ran to the old end date, or past the new one, move with it.
    const movesEnd = endChanged && endDate !== null &&
      (adSet.phase_end === campaign.end_date || (adSet.phase_end !== null && adSet.phase_end > endDate) || adSet.phase_end === null);
    return { adSet, budgetPence, phaseEnd: movesEnd ? endDate : adSet.phase_end, movesEnd };
  });
  // A published campaign must have somewhere on Meta to send the new amount.
  if (onMeta && !food && newPence !== oldPence && (plan.length === 0 || plan.some((entry) => entry.budgetPence === null))) {
    return { error: 'The ad set budgets of this campaign are not recorded here, so change the budget in Ads Manager.' };
  }
  if (plan.some((entry) => entry.budgetPence !== null && entry.budgetPence < 100)) {
    return { error: 'That budget is too small to share between the ad sets.' };
  }

  const persist = async (status: string, onlyIfStatus?: string) => {
    for (const { adSet, budgetPence, phaseEnd } of plan) {
      if (budgetPence === null && phaseEnd === adSet.phase_end) continue;
      await mustWrite(
        supabase
          .from('ad_sets')
          .update({ ...(budgetPence === null ? {} : { budget_amount: budgetPence / 100 }), phase_end: phaseEnd })
          .eq('id', adSet.id)
          .eq('campaign_id', campaignId)
          .select('id'),
        'the ad set budget',
      );
    }
    await saveCampaign(supabase, accountId, campaignId, {
      budget_amount: newPence / 100,
      end_date: endDate,
      status,
      publish_error: null,
    }, onlyIfStatus);
  };

  if (neverOnMeta) {
    try {
      // Claim-aware, so a publish that has just started is not changed underneath itself.
      await mustWrite(
        supabase
          .from('meta_campaigns')
          .update({ budget_amount: newPence / 100, end_date: endDate, publish_error: null })
          .eq('id', campaignId)
          .eq('account_id', accountId)
          .eq('status', 'DRAFT')
          .or(noLivePublishFilter())
          .select('id'),
        'the campaign',
      );
      await persist('DRAFT');
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'The change could not be saved.' };
    }
    return { success: true };
  }

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;

  const targets: Array<{ metaId: string; pence: number | null; endTime: string | undefined }> = food
    ? [{ metaId: campaign.meta_campaign_id as string, pence: newPence, endTime: undefined }]
    : plan
        .map(({ adSet, budgetPence, phaseEnd, movesEnd }) => ({
          metaId: adSet.meta_adset_id as string,
          pence: budgetPence,
          endTime: movesEnd && phaseEnd
            ? adSet.ads_stop_time
              ? toLondonDateTime(phaseEnd, adSet.ads_stop_time)
              : toNextMidnightLondon(phaseEnd)
            : undefined,
        }))
        .filter((target) => target.metaId && (target.pence !== null || target.endTime));

  const readAll = async () => {
    const held = [];
    for (const { metaId } of targets) held.push(await readMetaBudget(metaId, access.accessToken));
    return held;
  };
  let before: Awaited<ReturnType<typeof readAll>>;
  try {
    before = await readAll();
  } catch (error) {
    return { error: `Meta could not be checked, so nothing was changed. ${error instanceof Error ? error.message : ''}`.trim() };
  }

  try {
    await saveCampaign(supabase, accountId, campaignId, { status: 'NEEDS_ATTENTION' }, campaign.status);
  } catch {
    return { error: 'The campaign changed while it was being edited. Refresh and try again.' };
  }

  try {
    for (const { metaId, pence, endTime } of targets) {
      await updateMetaBudget(metaId, access.accessToken, {
        ...(pence === null ? {} : daily ? { dailyBudget: pence / 100 } : { lifetimeBudget: pence / 100 }),
        ...(endTime ? { endTime } : {}),
      });
      const held = await readMetaBudget(metaId, access.accessToken);
      if (pence !== null && held[daily ? 'dailyBudgetMinor' : 'lifetimeBudgetMinor'] !== pence) {
        throw new Error('Meta did not confirm the new budget.');
      }
      if (endTime && (!held.endTime || Date.parse(held.endTime) !== Date.parse(endTime))) {
        throw new Error('Meta did not confirm the new end date.');
      }
    }
    await persist(campaign.status, 'NEEDS_ATTENTION');
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    // Put back anything that did change. If Meta then holds what it held before, the
    // campaign can be left as it was.
    for (const [index, { metaId, endTime }] of targets.entries()) {
      try {
        const now = await readMetaBudget(metaId, access.accessToken);
        const old = before[index]!;
        if (JSON.stringify(now) === JSON.stringify(old)) continue;
        const amount = daily ? old.dailyBudgetMinor : old.lifetimeBudgetMinor;
        await updateMetaBudget(metaId, access.accessToken, {
          ...(amount === null ? {} : daily ? { dailyBudget: amount / 100 } : { lifetimeBudget: amount / 100 }),
          ...(endTime && old.endTime ? { endTime: old.endTime } : {}),
        });
      } catch (restoreError) {
        console.error('[campaigns] Could not put a budget back on Meta', { campaignId, metaId, error: restoreError });
      }
    }
    if (JSON.stringify(await readAll().catch(() => null)) === JSON.stringify(before)) {
      try {
        await saveCampaign(supabase, accountId, campaignId, { status: campaign.status }, 'NEEDS_ATTENTION');
        return { error: `The change did not go through, so the old budget and dates still apply. ${reason}`.trim() };
      } catch {
        // Fall through and stop the campaign: its record can no longer be trusted.
      }
    }
    return stopAfterFailure(
      supabase,
      accountId,
      campaign,
      access.accessToken,
      access.adAccountId,
      `The change only partly applied, so check the budget in Ads Manager and save it again. ${reason}`.trim(),
    );
  }
  return { success: true };
}
