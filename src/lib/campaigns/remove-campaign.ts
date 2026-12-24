import { loadMetaAccess } from '@/lib/campaigns/meta-access';
import { stopOnMeta } from '@/lib/campaigns/meta-state';
import { isPublishInProgress, noLivePublishFilter } from '@/lib/campaigns/publish-lock';
import { mustWrite } from '@/lib/campaigns/writes';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

const BUSY = 'This campaign is being published. Wait a few minutes, then try again.';

/**
 * Remove a campaign without ever leaving it spending out of sight. One that reached Meta is
 * paused there, read back, and only then hidden (the row and its history are kept). One that
 * never reached Meta is deleted.
 */
export async function removeCampaign(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
): Promise<{ success: true } | { error: string }> {
  const { data: campaign, error } = await supabase
    .from('meta_campaigns')
    .select('id, meta_campaign_id, publish_started_at, archived_at')
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .maybeSingle<{ id: string; meta_campaign_id: string | null; publish_started_at: string | null; archived_at: string | null }>();

  if (error) return { error: `Could not load the campaign: ${error.message}` };
  if (!campaign || campaign.archived_at) return { error: 'Campaign not found.' };
  if (isPublishInProgress(campaign.publish_started_at)) return { error: BUSY };

  if (!campaign.meta_campaign_id) {
    const { data: deleted, error: deleteError } = await supabase
      .from('meta_campaigns')
      .delete()
      .eq('id', campaignId)
      .eq('account_id', accountId)
      .is('meta_campaign_id', null)
      .or(noLivePublishFilter())
      .select('id');
    if (deleteError) return { error: deleteError.message };
    if (!deleted?.length) return { error: BUSY };
    return { success: true };
  }

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) {
    return { error: `Not deleted: the ads could not be stopped on Meta. ${access.error}` };
  }

  const stop = await stopOnMeta(campaign.meta_campaign_id, access.accessToken, access.adAccountId);
  if (!stop.stopped) {
    return {
      error: `Not deleted: Meta did not confirm that the ads are stopped, so they may still be spending. ${stop.reason}`,
    };
  }

  try {
    await mustWrite(
      supabase
        .from('meta_campaigns')
        .update({
          archived_at: new Date().toISOString(),
          status: 'PAUSED',
          meta_status: 'PAUSED',
          publish_started_at: null,
        })
        .eq('id', campaignId)
        .eq('account_id', accountId)
        .select('id'),
      'the removal',
    );
  } catch (writeError) {
    console.error('[removeCampaign] Stopped on Meta but not removed', { campaignId, error: writeError });
    return { error: 'The ads are stopped on Meta, but the campaign could not be removed here. Try deleting it again.' };
  }

  return { success: true };
}
