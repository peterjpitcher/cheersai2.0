import { getMetaAdAccountTokens } from '@/lib/meta/ad-account-tokens';
import { ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';

const logger = createLogger('meta-access');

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
    if (error) {
      logger.error('could not load the Meta Ads account', toLoggableError(error), { accountId });
      return { error: 'Could not load the Meta Ads account. Please try again.' };
    }
    return { accessToken, adAccountId: data?.meta_account_id ?? null };
  } catch (tokenError) {
    logger.error('could not load the Meta Ads token', toLoggableError(tokenError), { accountId });
    // This one is already written for the owner, and says to reconnect.
    if (tokenError instanceof Error && tokenError.name === 'MetaAdTokenDecryptError') return { error: tokenError.message };
    return { error: ownerMessage(tokenError, 'Could not load your Meta Ads sign-in. Reconnect Meta Ads in Connections.') };
  }
}
