import { loadMetaAccess } from '@/lib/campaigns/meta-access';
import { stopOnMeta } from '@/lib/campaigns/meta-state';
import { claimPublish, releasePublish } from '@/lib/campaigns/publish-lock';
import { mustWrite } from '@/lib/campaigns/writes';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('remove-campaign');

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

const BUSY = 'Something else is running on this campaign. Wait a few minutes, then try again.';

/**
 * Remove a campaign without ever leaving it spending out of sight. One that reached Meta is
 * paused there, read back, and only then hidden (the row and its history are kept). One that
 * never reached Meta is deleted. Refused while a publish, resume or edit is in flight.
 */
export async function removeCampaign(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
): Promise<{ success: true } | { error: string }> {
  let claimed: { claim: string; row: { meta_campaign_id: string | null } } | null;
  try {
    claimed = await claimPublish(supabase, campaignId, accountId, { columns: 'id, meta_campaign_id' });
  } catch (error) {
    logger.error('could not claim the campaign', toLoggableError(error), { campaignId });
    return { error: 'Could not delete the campaign. Please try again.' };
  }
  if (!claimed) {
    const { data, error } = await supabase
      .from('meta_campaigns')
      .select('id, archived_at')
      .eq('id', campaignId)
      .eq('account_id', accountId)
      .maybeSingle<{ id: string; archived_at: string | null }>();
    if (error) {
      logger.error('could not load the campaign', toLoggableError(error), { campaignId });
      return { error: 'Could not load the campaign. Please try again.' };
    }
    return { error: !data || data.archived_at ? 'Campaign not found.' : BUSY };
  }

  const { claim, row } = claimed;
  try {
    return await remove(supabase, accountId, campaignId, claim, row.meta_campaign_id);
  } finally {
    await releasePublish(supabase, campaignId, accountId, claim);
  }
}

async function remove(
  supabase: SupabaseClientLike,
  accountId: string,
  campaignId: string,
  claim: string,
  metaCampaignId: string | null,
): Promise<{ success: true } | { error: string }> {
  if (!metaCampaignId) {
    const { data: deleted, error: deleteError } = await supabase
      .from('meta_campaigns')
      .delete()
      .eq('id', campaignId)
      .eq('account_id', accountId)
      .eq('publish_started_at', claim)
      .select('id');
    if (deleteError) {
      logger.error('could not delete the campaign', toLoggableError(deleteError), { campaignId });
      return { error: 'Could not delete the campaign. Please try again.' };
    }
    if (!deleted?.length) return { error: BUSY };
    return { success: true };
  }

  const access = await loadMetaAccess(supabase, accountId);
  if ('error' in access) {
    return { error: `Not deleted: the ads could not be stopped on Meta. ${access.error}` };
  }

  const stop = await stopOnMeta(metaCampaignId, access.accessToken, access.adAccountId);
  if (!stop.stopped) {
    const message = `Not deleted: Meta did not confirm that the ads are stopped, so they may still be spending. ${stop.reason}`;
    const { error } = await supabase
      .from('meta_campaigns')
      .update({ status: 'NEEDS_ATTENTION', archived_at: null, publish_error: message })
      .eq('id', campaignId)
      .eq('account_id', accountId);
    if (error) logger.error('could not record the unconfirmed stop', toLoggableError(error), { campaignId });
    return { error: message };
  }

  try {
    await mustWrite(
      supabase
        .from('meta_campaigns')
        .update({ archived_at: new Date().toISOString(), status: 'PAUSED', meta_status: 'PAUSED' })
        .eq('id', campaignId)
        .eq('account_id', accountId)
        .eq('publish_started_at', claim)
        .select('id'),
      'the removal',
    );
  } catch (writeError) {
    logger.error('stopped on Meta but not removed', toLoggableError(writeError), { campaignId });
    return { error: 'The ads are stopped on Meta, but the campaign could not be removed here. Try deleting it again.' };
  }

  return { success: true };
}
