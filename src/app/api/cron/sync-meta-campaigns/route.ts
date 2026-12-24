import { NextResponse } from 'next/server';
import { checkCompletedCampaign, syncMetaCampaignPerformance } from '@/lib/campaigns/performance-sync';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('sync-meta-campaigns');

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function handle(request: Request) {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const supabase = createServiceSupabaseClient();

  // Fetch the published campaigns that are on, paused or need checking. Removed ones are
  // left out.
  const { data: published, error: publishedError } = await supabase
    .from('meta_campaigns')
    .select('id, account_id')
    .is('archived_at', null)
    .not('meta_campaign_id', 'is', null)
    .in('status', ['ACTIVE', 'PAUSED', 'NEEDS_ATTENTION']);
  if (publishedError) {
    return NextResponse.json({ error: `meta_campaigns lookup failed: ${publishedError.message}` }, { status: 500 });
  }

  // Completed campaigns are not synced, but one switched on again in Ads Manager must not go
  // unseen. Those completed (last synced) in the last 90 days get a light, read-only look.
  const { data: completed, error: completedError } = await supabase
    .from('meta_campaigns')
    .select('id, account_id')
    .is('archived_at', null)
    .not('meta_campaign_id', 'is', null)
    .eq('status', 'COMPLETED')
    .gte('last_synced_at', new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString());
  if (completedError) {
    return NextResponse.json({ error: `meta_campaigns lookup failed: ${completedError.message}` }, { status: 500 });
  }

  // Offboarded brands have had their ads token deleted on purpose, so their
  // campaigns cannot sync; skip them rather than log a failure every day.
  const { data: offboarded, error: offboardedError } = await supabase
    .from('accounts')
    .select('id')
    .not('offboarded_at', 'is', null);
  if (offboardedError) {
    return NextResponse.json({ error: `accounts lookup failed: ${offboardedError.message}` }, { status: 500 });
  }
  const skip = new Set((offboarded ?? []).map((row) => row.id as string));

  // Brands that disconnected Meta Ads (or are mid-reconnect) have no usable
  // token either; sync only brands whose ads setup is complete, as the
  // optimiser cron does.
  const { data: setUpAds, error: setUpAdsError } = await supabase
    .from('meta_ad_accounts')
    .select('account_id')
    .eq('setup_complete', true);
  if (setUpAdsError) {
    return NextResponse.json({ error: `meta_ad_accounts lookup failed: ${setUpAdsError.message}` }, { status: 500 });
  }
  const setUp = new Set((setUpAds ?? []).map((row) => row.account_id as string));

  const usable = (campaign: { account_id: unknown }) =>
    !skip.has(campaign.account_id as string) && setUp.has(campaign.account_id as string);
  const campaigns = (published ?? []).filter(usable);
  const finished = (completed ?? []).filter(usable);

  if (!campaigns.length && !finished.length) {
    return NextResponse.json({ synced: 0 });
  }

  let synced = 0;
  let failedObjects = 0;
  const failedCampaignIds: string[] = [];

  for (const campaign of campaigns) {
    try {
      const result = await syncMetaCampaignPerformance(campaign.id, { supabase });
      failedObjects += result?.failed ?? 0;
      synced++;
    } catch (err) {
      logger.error(`Failed for campaign ${campaign.id}`, toLoggableError(err));
      failedCampaignIds.push(campaign.id);
      // Continue to next campaign on error
    }
  }

  for (const campaign of finished) {
    try {
      await checkCompletedCampaign(campaign.id, supabase);
    } catch (err) {
      console.error(`[sync-meta-campaigns] Could not check completed campaign ${campaign.id}:`, err);
      failedCampaignIds.push(campaign.id);
    }
  }

  // Return a failure status when there were campaigns to sync but all of them failed, so the
  // scheduler/monitor sees a broken run instead of an implicit 200.
  const allFailed = synced === 0 && failedCampaignIds.length > 0;
  return NextResponse.json(
    { synced, failed: failedCampaignIds.length, failedCampaignIds, failedObjects },
    { status: allFailed ? 500 : 200 },
  );
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
