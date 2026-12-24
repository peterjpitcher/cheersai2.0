'use server';

import { revalidatePath } from 'next/cache';

import { requireFeatureContext } from '@/lib/auth/features';
import { requireAuthContext } from '@/lib/auth/server';
import { refusePaidAction } from '@/lib/campaigns/guards';
import { changeBudget, checkOnMeta, resumeOnMeta, type BudgetChange } from '@/lib/campaigns/lifecycle';
import { assertCampaignMediaBelongsToBrand } from '@/lib/campaigns/media-ownership';
import type { SpendTerms } from '@/lib/campaigns/spend';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

type Result = { success?: boolean; error?: string; message?: string };

const logger = createLogger('campaign-actions');

function notAdded(error: unknown): Result {
  logger.error('could not add the campaign image', toLoggableError(error));
  return { error: 'The image was not added. Please try again.' };
}

function refresh(campaignId: string) {
  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${campaignId}`);
}

/** Ask Meta what the campaign is doing and record it. Like a sync, open to any member. */
export async function checkCampaignOnMeta(campaignId: string): Promise<Result> {
  // Not gated on the paid ads switch: a campaign Meta is running must always be checkable.
  const { accountId } = await requireAuthContext();
  const result = await checkOnMeta(createServiceSupabaseClient(), accountId, campaignId);
  refresh(campaignId);
  return result;
}

export async function resumeCampaign(campaignId: string, confirmed?: SpendTerms): Promise<Result> {
  const ctx = await requireFeatureContext('paidAds');
  const refused = await refusePaidAction(ctx, { owner: true, capability: 'publish' });
  if (refused) return { error: refused };
  const result = await resumeOnMeta(createServiceSupabaseClient(), ctx.accountId, campaignId, confirmed);
  refresh(campaignId);
  return result;
}

/** Change the budget or end date. A billing hold blocks it, as it may raise the spend. */
export async function updateCampaignBudget(campaignId: string, change: BudgetChange): Promise<Result> {
  const ctx = await requireFeatureContext('paidAds');
  const refused = await refusePaidAction(ctx, { owner: true, capability: 'publish' });
  if (refused) return { error: refused };
  const result = await changeBudget(createServiceSupabaseClient(), ctx.accountId, campaignId, change);
  refresh(campaignId);
  return result;
}

/** Give the ad sets of a draft that have no picture the chosen one. */
export async function setCampaignImage(campaignId: string, mediaAssetId: string): Promise<Result> {
  const ctx = await requireFeatureContext('paidAds');
  const refused = await refusePaidAction(ctx, { capability: 'create' });
  if (refused) return { error: refused };
  const supabase = createServiceSupabaseClient();

  try {
    await assertCampaignMediaBelongsToBrand(supabase, ctx.accountId, [{ adset_media_asset_id: mediaAssetId, ads: [] }]);
  } catch (error) {
    logger.error('could not check a campaign image', toLoggableError(error));
    return { error: ownerMessage(error, 'Could not check that image.') };
  }

  const { data: campaign, error: campaignError } = await supabase
    .from('meta_campaigns')
    .select('id, status')
    .eq('id', campaignId)
    .eq('account_id', ctx.accountId)
    .is('archived_at', null)
    .maybeSingle<{ id: string; status: string }>();
  if (campaignError) return notAdded(campaignError);
  if (!campaign || campaign.status !== 'DRAFT') return { error: 'Images can only be added to a draft.' };

  const { data: updated, error } = await supabase
    .from('ad_sets')
    .update({ adset_media_asset_id: mediaAssetId })
    .eq('campaign_id', campaign.id)
    .is('adset_media_asset_id', null)
    .select('id');
  if (error) return notAdded(error);
  if (!updated?.length) return { error: 'The image was not added: every ad set already has one.' };

  refresh(campaignId);
  return { success: true };
}
