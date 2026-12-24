import { NextResponse } from 'next/server';

import { runMetaCampaignOptimisation } from '@/lib/campaigns/optimisation';
import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import { syncMetaCampaignPerformance } from '@/lib/campaigns/performance-sync';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('optimise-meta-campaigns');

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function handle(request: Request) {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const supabase = createServiceSupabaseClient();
  const { data: accounts, error } = await supabase
    .from('meta_ad_accounts')
    .select('account_id')
    .eq('setup_complete', true);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const results: Array<{
    accountId: string;
    evaluatedAdSets?: number;
    plannedActions?: number;
    appliedActions?: number;
    failedActions?: number;
    synced?: number;
    syncFailed?: number;
    error?: string;
  }> = [];

  for (const account of accounts ?? []) {
    const accountId = typeof account.account_id === 'string' ? account.account_id : '';
    if (!accountId) continue;

    try {
      // Brands without a stored access token are skipped, as the old
      // access_token <> '' filter did before tokens moved to encrypted storage.
      const { accessToken } = await getMetaAdAccountTokens(supabase, accountId);
      if (!accessToken) continue;

      const { synced, failed } = await syncAccountCampaignPerformance(supabase, accountId);
      const result = await runMetaCampaignOptimisation({
        accountId,
        mode: 'recommend',
        supabase,
      });
      results.push({
        accountId,
        synced,
        syncFailed: failed,
        evaluatedAdSets: result.evaluatedAdSets,
        plannedActions: result.plannedActions,
        appliedActions: result.appliedActions,
        failedActions: result.failedActions,
      });
    } catch (err) {
      logger.error(`Failed for account ${accountId}`, toLoggableError(err));
      results.push({
        accountId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Surface a failure status to the scheduler/monitor when there was work to do but every
  // account errored — otherwise a fully-broken run (expired token, schema gap) looks healthy.
  const erroredAccounts = results.filter((result) => result.error).length;
  const allFailed = results.length > 0 && erroredAccounts === results.length;
  return NextResponse.json(
    { accounts: results.length, results },
    { status: allFailed ? 500 : 200 },
  );
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}

async function syncAccountCampaignPerformance(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
) {
  const { data: campaigns, error } = await supabase
    .from('meta_campaigns')
    .select('id')
    .eq('account_id', accountId)
    .is('archived_at', null)
    .not('meta_campaign_id', 'is', null)
    .in('status', ['ACTIVE', 'PAUSED', 'NEEDS_ATTENTION']);
  if (error) throw new Error(`meta_campaigns lookup failed: ${error.message}`);

  let synced = 0;
  let failed = 0;
  for (const campaign of campaigns ?? []) {
    try {
      await syncMetaCampaignPerformance(campaign.id, { accountId, supabase });
      synced++;
    } catch (error) {
      failed++;
      logger.error(`Performance sync failed for ${campaign.id}`, toLoggableError(error));
    }
  }

  return { synced, failed };
}
