import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

/** The brand's ads token and ad account id. Returns a reason instead of throwing. */
export async function loadMetaAccess(
  supabase: SupabaseClientLike,
  accountId: string,
): Promise<{ accessToken: string; adAccountId: string | null } | { error: string }> {
  try {
    const { accessToken } = await getMetaAdAccountTokens(supabase, accountId);
    if (!accessToken) return { error: 'Meta Ads account not connected. Please reconnect in Connections.' };
    const { data, error } = await supabase
      .from('meta_ad_accounts')
      .select('meta_account_id')
      .eq('account_id', accountId)
      .maybeSingle<{ meta_account_id: string | null }>();
    if (error) return { error: `Could not load the Meta Ads account: ${error.message}` };
    return { accessToken, adAccountId: data?.meta_account_id ?? null };
  } catch (tokenError) {
    return { error: tokenError instanceof Error ? tokenError.message : 'Could not load the Meta Ads token.' };
  }
}
