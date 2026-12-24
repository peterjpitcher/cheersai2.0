/**
 * Pause, check, resume and edit a campaign that is, or may be, on Meta. Each records what
 * Meta confirmed, never what was asked for. While a change is in flight the row reads
 * NEEDS_ATTENTION, so a run that dies part way is shown as such and counted as able to spend.
 */
import { DateTime } from 'luxon';

import { splitBudgetPence, splitError } from '@/lib/campaigns/budget-allocation';
import { loadMetaAccess } from '@/lib/campaigns/meta-access';
import { isMetaObjectMissing, metaWords, stopOnMeta } from '@/lib/campaigns/meta-state';
import {
  cancelClaim,
  claimPublish,
  claimStamps,
  holdsClaim,
  isPublishInProgress,
  releasePublish,
} from '@/lib/campaigns/publish-lock';
import { formatPounds, spendMatches, type SpendTerms } from '@/lib/campaigns/spend';
import { toLondonDateTime, toNextMidnightLondon } from '@/lib/campaigns/time-utils';
import { mustWrite } from '@/lib/campaigns/writes';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { OwnerError, ownerMessage } from '@/lib/errors/owner-message';
import {
  readMetaBudget,
  readMetaObjectStatus,
  setMetaObjectStatus,
  updateMetaBudget,
} from '@/lib/meta/marketing';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('campaign-lifecycle');

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;
type Result = { success: true; message?: string } | { error: string };

interface LifecycleAdSet {
  id: string;
  name: string;
  meta_adset_id: string | null;
  budget_amount: number | null;
  phase_start: string | null;
  phase_end: string | null;
  ads_stop_time: string | null;
  ads?: Array<{
    meta_ad_id: string | null;
    status: string | null;
    meta_status: string | null;
    metrics_spend?: number | string | null;
    metrics_impressions?: number | string | null;
  }>;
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
  metrics_spend?: number | string | null;
  metrics_impressions?: number | string | null;
  ad_sets?: LifecycleAdSet[];
}

/** A claimed campaign, and everything a change to it needs. */
interface Run {
  supabase: SupabaseClientLike;
  accountId: string;
  campaign: LifecycleCampaign;
  claim: string;
}

const COLUMNS =
  'id, meta_campaign_id, status, campaign_kind, budget_type, budget_amount, start_date, end_date, publish_started_at, delivery_schedule, metrics_spend, metrics_impressions, ad_sets(id, name, meta_adset_id, budget_amount, phase_start, phase_end, ads_stop_time, ads(meta_ad_id, status, meta_status, metrics_spend, metrics_impressions))';

const UNFINISHED = 'Publishing did not finish. The campaign is paused on Meta: publish again to finish it.';
const STILL_RUNNING =
  'Paused on Meta, but something was still running on this campaign. Press Check on Meta in a few minutes.';
export const BUSY = 'Something else is running on this campaign. Wait a few minutes, then try again.';

const NOT_FOUND = 'Campaign not found.';

async function loadCampaign(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
): Promise<{ campaign: LifecycleCampaign } | { error: string }> {
  const { data, error } = await supabase
    .from('meta_campaigns')
    .select(COLUMNS)
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .is('archived_at', null)
    .maybeSingle<LifecycleCampaign>();
  if (error) {
    logger.error('could not load the campaign', toLoggableError(error), { campaignId });
    return { error: 'Could not load the campaign. Please try again.' };
  }
  if (!data) return { error: NOT_FOUND };
  return { campaign: data };
}

/** Run a change while nothing else can change what Meta holds. */
async function withClaim(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  work: (run: Run) => Promise<Result>,
): Promise<Result> {
  let claimed: { claim: string; row: LifecycleCampaign } | null;
  try {
    claimed = await claimPublish<LifecycleCampaign>(supabase, campaignId, accountId, { columns: COLUMNS });
  } catch (error) {
    logger.error('could not claim the campaign', toLoggableError(error), { campaignId });
    return { error: 'Could not start on this campaign. Please try again.' };
  }
  if (!claimed) {
    const loaded = await loadCampaign(supabase, accountId, campaignId);
    return 'error' in loaded ? loaded : { error: BUSY };
  }
  try {
    return await work({ supabase, accountId, campaign: claimed.row, claim: claimed.claim });
  } finally {
    await releasePublish(supabase, campaignId, accountId, claimed.claim);
  }
}

function todayInLondon(): string {
  return DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate() as string;
}

const pencesOf = (pounds: number | string | null | undefined) => Math.round(Number(pounds ?? 0) * 100);

/** Spend or impressions against the campaign or one of its ads mean it has been on. */
function hasRun(campaign: LifecycleCampaign): boolean {
  const delivered = [campaign, ...(campaign.ad_sets ?? []).flatMap((adSet) => adSet.ads ?? [])];
  return delivered.some((item) => Number(item.metrics_spend) > 0 || Number(item.metrics_impressions) > 0);
}

/**
 * Whether the campaign can simply be switched on and off, rather than published. One that has
 * ever run never goes back to being a draft, even if a later ad never reached Meta.
 */
function isFullyBuilt(campaign: LifecycleCampaign): boolean {
  if (['ACTIVE', 'PAUSED', 'COMPLETED'].includes(campaign.status) || hasRun(campaign)) return true;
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

/**
 * Write to the campaign row only while this run holds it. `evenIfCancelled` is for recording
 * how a run ended once a pause has cancelled it.
 */
async function saveClaimed(run: Run, patch: Record<string, unknown>, evenIfCancelled = false) {
  await mustWrite(
    run.supabase
      .from('meta_campaigns')
      .update(patch)
      .eq('id', run.campaign.id)
      .eq('account_id', run.accountId)
      .in('publish_started_at', evenIfCancelled ? claimStamps(run.claim) : [run.claim])
      .select('id'),
    'the campaign',
  );
}

/** Nobody can be sure it is off. Written whatever else is going on, and never hidden. */
async function saveUnproven(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  message: string,
) {
  try {
    await mustWrite(
      supabase
        .from('meta_campaigns')
        .update({ status: 'NEEDS_ATTENTION', archived_at: null, publish_error: message })
        .eq('id', campaignId)
        .eq('account_id', accountId)
        .select('id'),
      'the campaign',
    );
  } catch (error) {
    logger.error('failed to record that a campaign may be spending', toLoggableError(error), { campaignId });
  }
}

/** After a failed change: stop the campaign, then record whether that could be proved. */
async function stopAfterFailure(
  run: Run,
  accessToken: string,
  adAccountId: string | null,
  problem: string,
): Promise<{ error: string }> {
  const stop = await stopOnMeta(run.campaign.meta_campaign_id as string, accessToken, adAccountId);
  if (!stop.stopped) {
    const message = `${problem} Meta did not confirm that it is paused, so it may be spending. Press Pause campaign, or check Ads Manager.`;
    await saveUnproven(run.supabase, run.accountId, run.campaign.id, message);
    return { error: message };
  }
  const message = `${problem} The campaign has been paused.`;
  try {
    await saveClaimed(run, { status: 'PAUSED', meta_status: 'PAUSED', publish_error: message }, true);
  } catch (error) {
    logger.error('failed to record a failed change', toLoggableError(error), { campaignId: run.campaign.id });
  }
  return { error: message };
}

const UNCANCELLED =
  'The pause could not be confirmed: something else is running on this campaign and may switch it on. Press Pause campaign again.';

/**
 * Cancel whatever run holds the campaign, looking again once if it changed hands. True only
 * when the run is marked cancelled or nothing holds the campaign.
 */
async function cancelCurrentClaim(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  stamp: string,
): Promise<boolean> {
  try {
    if (await cancelClaim(supabase, campaignId, accountId, stamp)) return true;
    const latest = await loadCampaign(supabase, accountId, campaignId);
    // A removed campaign has no run to cancel: nothing can claim it.
    if ('error' in latest) return latest.error === NOT_FOUND;
    const current = latest.campaign.publish_started_at;
    if (!isPublishInProgress(current)) return true;
    return await cancelClaim(supabase, campaignId, accountId, current as string);
  } catch (error) {
    logger.error('could not cancel the run in progress', toLoggableError(error), { campaignId });
    return false;
  }
}

/** Pause never waits for another run: stopping spend comes first. */
export async function pauseOnMeta(supabase: SupabaseClientLike, accountId: string, campaignId: string): Promise<Result> {
  const loaded = await loadCampaign(supabase, accountId, campaignId);
  if ('error' in loaded) return loaded;
  const { campaign } = loaded;

  const running = isPublishInProgress(campaign.publish_started_at);
  const cancelled = !running ||
    (await cancelCurrentClaim(supabase, accountId, campaignId, campaign.publish_started_at as string));
  if (!campaign.meta_campaign_id) {
    if (!cancelled) {
      await saveUnproven(supabase, accountId, campaignId, UNCANCELLED);
      return { error: UNCANCELLED };
    }
    return running
      ? { success: true, message: 'Publishing is being stopped.' }
      : { error: 'Campaign has not been published to Meta yet.' };
  }

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;

  const stop = await stopOnMeta(campaign.meta_campaign_id, access.accessToken, access.adAccountId);
  if (!stop.stopped) {
    const message = `Meta did not confirm the pause, so the campaign may still be spending. ${stop.reason}`;
    // A row already shown as on stays so; anything that read as off must not.
    if (campaign.status !== 'ACTIVE') await saveUnproven(supabase, accountId, campaignId, message);
    return { error: message };
  }

  // A run that could not be cancelled may switch the campaign on again at any moment.
  if (!cancelled) {
    await saveUnproven(supabase, accountId, campaignId, UNCANCELLED);
    return { error: UNCANCELLED };
  }

  const built = isFullyBuilt(campaign);
  const metaStatus = stop.gone ? 'DELETED' : 'PAUSED';
  const settled = {
    status: built ? 'PAUSED' : 'DRAFT',
    meta_status: metaStatus,
    publish_error: built ? null : UNFINISHED,
  };
  const unsettled = { status: 'NEEDS_ATTENTION', meta_status: metaStatus, publish_error: STILL_RUNNING };
  const update = (patch: Record<string, unknown>) =>
    supabase.from('meta_campaigns').update(patch).eq('id', campaignId).eq('account_id', accountId);

  try {
    if (running) {
      // While another run is still going it could yet switch something on. If it has ended
      // since, its own record is out of date and the pause stands.
      const { data, error } = await update(unsettled).not('publish_started_at', 'is', null).select('id');
      if (error) throw new Error(error.message);
      if (data?.length) return { success: true, message: STILL_RUNNING };
      await mustWrite(update(settled).select('id'), 'the pause');
      return { success: true };
    }

    // Only if nothing has touched the campaign since it was read.
    let query = update({ ...settled, publish_started_at: null }).eq('status', campaign.status);
    query = campaign.publish_started_at
      ? query.eq('publish_started_at', campaign.publish_started_at)
      : query.is('publish_started_at', null);
    const { data, error } = await query.select('id');
    if (error) throw new Error(error.message);
    if (data?.length) return { success: true };

    // Something else ran while Meta was answering, and may have switched the campaign on.
    const latest = await loadCampaign(supabase, accountId, campaignId);
    const stopped = 'error' in latest
      ? latest.error === NOT_FOUND
      : !isPublishInProgress(latest.campaign.publish_started_at) ||
        (await cancelCurrentClaim(supabase, accountId, campaignId, latest.campaign.publish_started_at as string));
    const again = await stopOnMeta(campaign.meta_campaign_id, access.accessToken, access.adAccountId);
    if (!again.stopped) {
      const message = `Meta did not confirm the pause, so the campaign may still be spending. ${again.reason}`;
      await saveUnproven(supabase, accountId, campaignId, message);
      return { error: message };
    }
    if (!stopped) {
      await saveUnproven(supabase, accountId, campaignId, UNCANCELLED);
      return { error: UNCANCELLED };
    }
    await mustWrite(update(unsettled).select('id'), 'the pause');
    return { success: true, message: STILL_RUNNING };
  } catch (error) {
    logger.error('paused on Meta but not saved', toLoggableError(error), { campaignId });
    return { error: 'The campaign is paused on Meta, but that could not be saved here. Press Check on Meta.' };
  }
}

export async function checkOnMeta(supabase: SupabaseClientLike, accountId: string, campaignId: string): Promise<Result> {
  return withClaim(supabase, accountId, campaignId, async (run) => {
    const { campaign } = run;
    if (!campaign.meta_campaign_id) return { error: 'Campaign has not been published to Meta yet.' };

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
        logger.error('could not check the campaign on Meta', toLoggableError(error), { campaignId: campaign.id });
        return { error: `Meta could not be checked, so nothing was changed. ${metaWords(error, '')}`.trim() };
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

    // On or off is not enough: a change cut short can leave Meta holding another budget.
    if (built && configured !== 'DELETED') {
      let difference: string | null;
      try {
        difference = await budgetDifference(campaign, access.accessToken);
      } catch (error) {
        logger.error('could not check the campaign on Meta', toLoggableError(error), { campaignId: campaign.id });
        return { error: `Meta could not be checked, so nothing was changed. ${metaWords(error, '')}`.trim() };
      }
      if (difference) {
        const problem = `${message} ${difference} Press Pause campaign, then save the budget again.`;
        try {
          await saveClaimed(run, { status: 'NEEDS_ATTENTION', meta_status: effective, publish_error: problem });
        } catch {
          return { error: `${problem} That could not be saved here, so check again.` };
        }
        return { error: problem };
      }
    }

    try {
      await saveClaimed(run, {
        status,
        meta_status: effective,
        publish_error: built ? null : status === 'DRAFT' ? UNFINISHED : message,
      });
    } catch {
      return { error: `${message} That could not be saved here, so check again.` };
    }
    return { success: true, message };
  });
}

/**
 * Why the budget Meta holds is not the one shown here, or null when they agree. Throws when
 * Meta cannot be read.
 */
async function budgetDifference(campaign: LifecycleCampaign, accessToken: string): Promise<string | null> {
  const food = campaign.campaign_kind === 'food_booking';
  const adSets = campaign.ad_sets ?? [];
  const totalPence = pencesOf(campaign.budget_amount);
  if (!food) {
    // A finished stage keeps the daily amount it ran at, so only the rest must match a daily
    // budget. A total budget covers every stage.
    const counted = campaign.budget_type === 'DAILY'
      ? adSets.filter((adSet) => !adSet.phase_end || adSet.phase_end >= todayInLondon())
      : adSets;
    const stored = counted.map((adSet) => pencesOf(adSet.budget_amount));
    if (adSets.some((adSet) => !adSet.meta_adset_id) || splitError(budgetShape(campaign), counted, totalPence, stored)) {
      return 'The ad set budgets do not add up to the campaign budget.';
    }
  }

  const field = campaign.budget_type === 'DAILY' ? 'dailyBudgetMinor' : 'lifetimeBudgetMinor';
  const targets = food
    ? [{ metaId: campaign.meta_campaign_id as string, pence: totalPence, type: 'campaign' as const }]
    : adSets.map((adSet) => ({ metaId: adSet.meta_adset_id as string, pence: pencesOf(adSet.budget_amount), type: 'adset' as const }));
  for (const { metaId, pence, type } of targets) {
    const held = (await readMetaBudget(metaId, accessToken, type))[field];
    if (held === null) return 'Meta did not say what budget it holds.';
    if (held !== pence) return `Meta holds a different budget (${formatPounds(held / 100)}) from the one shown here.`;
  }
  return null;
}

export async function resumeOnMeta(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  confirmed: SpendTerms | undefined,
): Promise<Result> {
  return withClaim(supabase, accountId, campaignId, (run) => resume(run, confirmed));
}

async function resume(run: Run, confirmed: SpendTerms | undefined): Promise<Result> {
  const { supabase, accountId, campaign } = run;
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
  const food = campaign.campaign_kind === 'food_booking';
  if (!food && campaign.end_date && campaign.end_date < todayInLondon()) {
    return { error: 'The end date has passed. Change the end date before resuming.' };
  }

  // What Meta is about to be allowed to spend must be what was confirmed.
  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;

  try {
    const difference = await budgetDifference(campaign, access.accessToken);
    if (difference) return { error: `${difference} Save the budget again before resuming.` };
  } catch (error) {
    logger.error('could not check the budget on Meta', toLoggableError(error), { campaignId: campaign.id });
    return { error: `Meta could not be checked, so the campaign stays paused. ${metaWords(error, '')}`.trim() };
  }

  try {
    await saveClaimed(run, { status: 'NEEDS_ATTENTION' });
  } catch {
    return { error: 'The campaign changed while it was being resumed. Refresh and try again.' };
  }

  try {
    for (const metaId of childrenToSwitchOn(campaign, todayInLondon())) {
      await setMetaObjectStatus(metaId, access.accessToken, 'ACTIVE');
    }
    // The last look before money can move: a pause since the start cancels the claim.
    if (!(await holdsClaim(supabase, campaign.id, accountId, run.claim))) throw new OwnerError('It was paused meanwhile.');
    await setMetaObjectStatus(campaign.meta_campaign_id, access.accessToken, 'ACTIVE');
    const { status } = await readMetaObjectStatus(campaign.meta_campaign_id, access.accessToken);
    if (status?.toUpperCase() !== 'ACTIVE') throw new OwnerError('Meta did not confirm that it is on.');
    await saveClaimed(run, { status: 'ACTIVE', meta_status: 'ACTIVE', publish_error: null });
  } catch (error) {
    logger.error('could not resume the campaign', toLoggableError(error), { campaignId: campaign.id });
    return stopAfterFailure(
      run,
      access.accessToken,
      access.adAccountId,
      `The campaign could not be resumed. ${metaWords(error, '')}`.trim(),
    );
  }
  return { success: true };
}

export interface BudgetChange {
  budgetAmount: number;
  endDate: string | null;
}

/** The figures a split depends on, with the campaign total and end date to split for. */
function budgetShape(campaign: LifecycleCampaign, pence = pencesOf(campaign.budget_amount), endDate = campaign.end_date) {
  return { budget_type: campaign.budget_type, budget_amount: pence / 100, start_date: campaign.start_date, end_date: endDate };
}

/**
 * Change the budget, and for an evergreen campaign the end date, on Meta first and then
 * here. The split between ad sets is worked out afresh from the stage weights and the new
 * total; a stage that has ended on Meta keeps what Meta says it was given.
 */
export async function changeBudget(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  change: BudgetChange,
): Promise<Result> {
  return withClaim(supabase, accountId, campaignId, (run) => editBudget(run, change));
}

async function editBudget(run: Run, change: BudgetChange): Promise<Result> {
  const { supabase, accountId, campaign } = run;
  const onMeta = Boolean(campaign.meta_campaign_id) && ['ACTIVE', 'PAUSED', 'COMPLETED'].includes(campaign.status);
  if (!onMeta && !(campaign.status === 'DRAFT' && !campaign.meta_campaign_id)) {
    return { error: 'The budget of this campaign cannot be changed in its current state.' };
  }

  const newPence = Math.round(Number(change.budgetAmount) * 100);
  if (!Number.isFinite(newPence) || newPence < 100) return { error: 'The budget must be at least £1.' };

  const food = campaign.campaign_kind === 'food_booking';
  const daily = campaign.budget_type === 'DAILY';
  const today = todayInLondon();
  const endDate = change.endDate || null;
  const endChanged = endDate !== campaign.end_date;
  const adSets = campaign.ad_sets ?? [];
  // Over already: nothing it does can restart without a new end date and a resume.
  const over = onMeta && !food && (campaign.status === 'COMPLETED' || Boolean(campaign.end_date && campaign.end_date < today));
  if (over && !endChanged) return { error: 'This campaign has finished. Choose a later end date to extend it.' };

  if (endChanged) {
    if (campaign.campaign_kind !== 'evergreen') {
      return { error: 'Only the budget of this kind of campaign can be changed: its dates follow the event or service times.' };
    }
    if (campaign.delivery_schedule) {
      return { error: 'This campaign runs on set days and hours, so its end date cannot be changed here.' };
    }
    if (!endDate || !DateTime.fromISO(endDate).isValid || endDate < today || endDate < campaign.start_date) {
      return { error: 'Choose an end date that is today or later.' };
    }
    if (adSets.some((adSet) => adSet.phase_start && adSet.phase_start > endDate)) {
      return { error: 'That end date is before one of the campaign stages starts.' };
    }
  }

  // The stages that ran to the old end date, or past the new one, move with it.
  const stages = adSets.map((adSet) => {
    const movesEnd = endChanged && endDate !== null &&
      (adSet.phase_end === null || adSet.phase_end === campaign.end_date || adSet.phase_end > endDate);
    const ended = onMeta && !movesEnd && Boolean(adSet.phase_end) && (adSet.phase_end as string) < today;
    return { adSet, movesEnd, ended, phaseEnd: movesEnd ? endDate : adSet.phase_end };
  });
  if (endChanged && !stages.some((stage) => stage.movesEnd && (!onMeta || stage.adSet.meta_adset_id))) {
    return { error: 'No stage of this campaign ends on its end date, so there is nothing to change on Meta.' };
  }
  const live = stages.filter((stage) => !stage.ended);
  if (onMeta && !food && (live.length === 0 || live.some((stage) => !stage.adSet.meta_adset_id))) {
    return { error: 'The ad sets of this campaign are not recorded here, so change the budget in Ads Manager.' };
  }

  const persist = async (shares: Map<string, number>, patch: Record<string, unknown>) => {
    for (const { adSet, phaseEnd } of stages) {
      const pence = shares.get(adSet.id);
      if (pence === undefined && phaseEnd === adSet.phase_end) continue;
      await mustWrite(
        supabase
          .from('ad_sets')
          .update({ ...(pence === undefined ? {} : { budget_amount: pence / 100 }), phase_end: phaseEnd })
          .eq('id', adSet.id)
          .eq('campaign_id', campaign.id)
          .select('id'),
        'the ad set budget',
      );
    }
    await saveClaimed(run, { budget_amount: newPence / 100, end_date: endDate, publish_error: null, ...patch });
  };
  /** Put both tables back as they were read. */
  const restoreRows = async () => {
    for (const { adSet } of stages) {
      const { error } = await supabase
        .from('ad_sets')
        .update({ budget_amount: adSet.budget_amount, phase_end: adSet.phase_end })
        .eq('id', adSet.id)
        .eq('campaign_id', campaign.id);
      if (error) logger.error('could not put an ad set back', toLoggableError(error), { adSetId: adSet.id });
    }
    try {
      await saveClaimed(run, { budget_amount: campaign.budget_amount, end_date: campaign.end_date }, true);
    } catch (error) {
      logger.error('could not put the campaign budget back', toLoggableError(error), { campaignId: campaign.id });
    }
  };

  const liveAdSets = live.map((stage) => ({ ...stage.adSet, phase_end: stage.phaseEnd }));

  if (!onMeta) {
    // Publishing works the split out for itself, so only the dates of the stages are kept.
    try {
      await persist(new Map(), {});
    } catch (error) {
      await restoreRows();
      logger.error('could not save the change', toLoggableError(error), { campaignId: campaign.id });
      return { error: ownerMessage(error, 'The change could not be saved.') };
    }
    return { success: true };
  }

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) return access;
  const type = food ? ('campaign' as const) : ('adset' as const);
  const field = daily ? 'dailyBudgetMinor' : 'lifetimeBudgetMinor';
  const unreadable = (error: unknown) => {
    logger.error('could not read the budget on Meta', toLoggableError(error), { campaignId: campaign.id });
    return { error: `Meta could not be checked, so nothing was changed. ${metaWords(error, '')}`.trim() };
  };

  // Finished stages keep their money, so only the rest of the total is left to share.
  let spentPence = 0;
  const endedPence = new Map<string, number>();
  if (!food && !daily) {
    try {
      for (const { adSet } of stages.filter((stage) => stage.ended && stage.adSet.meta_adset_id)) {
        const held = (await readMetaBudget(adSet.meta_adset_id as string, access.accessToken, 'adset'))[field];
        if (held === null) return { error: 'Meta did not say what a finished stage was given, so nothing was changed.' };
        endedPence.set(adSet.id, held);
        spentPence += held;
      }
    } catch (error) {
      return unreadable(error);
    }
  }
  if (newPence <= spentPence) {
    return { error: `The finished stages already account for ${formatPounds(spentPence / 100)} of this budget.` };
  }

  let shares = new Map<string, number>();
  if (!food) {
    const shape = budgetShape(campaign, newPence - spentPence, endDate);
    shares = splitBudgetPence(shape, liveAdSets);
    const problem = splitError(shape, liveAdSets, newPence - spentPence, liveAdSets.map((adSet) => shares.get(adSet.id) ?? 0));
    if (problem) return { error: problem };
  }

  const targets: Array<{ metaId: string; pence: number; endTime: string | undefined }> = food
    ? [{ metaId: campaign.meta_campaign_id as string, pence: newPence, endTime: undefined }]
    : live.map(({ adSet, phaseEnd, movesEnd }) => ({
        metaId: adSet.meta_adset_id as string,
        pence: shares.get(adSet.id) as number,
        endTime: movesEnd && phaseEnd
          ? adSet.ads_stop_time
            ? toLondonDateTime(phaseEnd, adSet.ads_stop_time)
            : toNextMidnightLondon(phaseEnd)
          : undefined,
      }));

  const readAll = async () => {
    const held = [];
    for (const { metaId } of targets) held.push(await readMetaBudget(metaId, access.accessToken, type));
    return held;
  };
  let before: Awaited<ReturnType<typeof readAll>>;
  try {
    before = await readAll();
  } catch (error) {
    return unreadable(error);
  }

  try {
    await saveClaimed(run, { status: 'NEEDS_ATTENTION' });
  } catch {
    return { error: 'The campaign changed while it was being edited. Refresh and try again.' };
  }

  // A finished campaign may still be on at Meta: stop it, so a later end date cannot restart
  // spend before the owner has confirmed a resume.
  let status = campaign.status;
  if (over) {
    const stop = await stopOnMeta(campaign.meta_campaign_id as string, access.accessToken, access.adAccountId);
    if (!stop.stopped) {
      const message = `Nothing was changed: Meta did not confirm that the campaign is paused. ${stop.reason}`;
      await saveUnproven(supabase, accountId, campaign.id, message);
      return { error: message };
    }
    status = 'PAUSED';
  }

  try {
    for (const { metaId, pence, endTime } of targets) {
      await updateMetaBudget(metaId, access.accessToken, {
        ...(daily ? { dailyBudget: pence / 100 } : { lifetimeBudget: pence / 100 }),
        ...(endTime ? { endTime } : {}),
      });
      const held = await readMetaBudget(metaId, access.accessToken, type);
      if (held[field] !== pence) throw new OwnerError('Meta did not confirm the new budget.');
      if (endTime && (!held.endTime || Date.parse(held.endTime) !== Date.parse(endTime))) {
        throw new OwnerError('Meta did not confirm the new end date.');
      }
    }
    await persist(new Map([...endedPence, ...shares]), { status, ...(over ? { meta_status: 'PAUSED' } : {}) });
  } catch (error) {
    logger.error('the budget change did not go through', toLoggableError(error), { campaignId: campaign.id });
    const reason = metaWords(error, '');
    await restoreRows();
    // Put back anything that did change. If Meta then holds what it held before, the
    // campaign can be left as it was.
    for (const [index, { metaId, endTime }] of targets.entries()) {
      try {
        const now = await readMetaBudget(metaId, access.accessToken, type);
        const old = before[index]!;
        if (JSON.stringify(now) === JSON.stringify(old)) continue;
        const amount = old[field];
        await updateMetaBudget(metaId, access.accessToken, {
          ...(amount === null ? {} : daily ? { dailyBudget: amount / 100 } : { lifetimeBudget: amount / 100 }),
          ...(endTime && old.endTime ? { endTime: old.endTime } : {}),
        });
      } catch (restoreError) {
        logger.error('could not put a budget back on Meta', toLoggableError(restoreError), { campaignId: campaign.id, metaId });
      }
    }
    if (JSON.stringify(await readAll().catch(() => null)) === JSON.stringify(before)) {
      try {
        await saveClaimed(run, { status });
        return { error: `The change did not go through, so the old budget and dates still apply. ${reason}`.trim() };
      } catch {
        // Fall through and stop the campaign: its record can no longer be trusted.
      }
    }
    return stopAfterFailure(
      run,
      access.accessToken,
      access.adAccountId,
      `The change only partly applied, so check the budget in Ads Manager and save it again. ${reason}`.trim(),
    );
  }
  return over ? { success: true, message: 'Extended and paused. Press Resume campaign to start it again.' } : { success: true };
}
