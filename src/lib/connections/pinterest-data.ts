/**
 * What the Pinterest card on the Connections page shows. Returns null for a
 * brand without the Pinterest switch, so that brand never sees it, even if a
 * row is stored.
 */

import { requireAuthContext } from '@/lib/auth/server';
import { activeBrandHasPinterest } from '@/lib/connections/pinterest-access';
import { isPinterestConfigured } from '@/lib/connections/pinterest-config';
import { PINTEREST_PROVIDER } from '@/lib/connections/pinterest-messages';

export interface PinterestConnectionSummary {
  configured: boolean;
  status: 'active' | 'expiring' | 'needs_action';
  accountName: string | null;
  boardName: string | null;
  hasAccessToken: boolean;
}

interface PinterestRow {
  id: string;
  status: string | null;
  platform_account_name: string | null;
  metadata: Record<string, unknown> | null;
}

const WARNING_MS = 7 * 24 * 60 * 60 * 1000;

export async function getPinterestConnectionSummary(): Promise<PinterestConnectionSummary | null> {
  const ctx = await requireAuthContext();
  if (!activeBrandHasPinterest(ctx)) return null;
  const { supabase, accountId } = ctx;
  const configured = isPinterestConfigured();
  const none: PinterestConnectionSummary = {
    configured,
    status: 'needs_action',
    accountName: null,
    boardName: null,
    hasAccessToken: false,
  };

  const { data: row, error } = await supabase
    .from('social_connections')
    .select('id, status, platform_account_name, metadata')
    .eq('account_id', accountId)
    .eq('provider', PINTEREST_PROVIDER)
    .maybeSingle<PinterestRow>();
  if (error) throw error;
  if (!row) return none;

  // token_vault has no account_id; the connection id above is already brand-scoped.
  const { data: vaultRows, error: vaultError } = await supabase
    .from('token_vault')
    .select('token_type')
    .eq('social_connection_id', row.id);
  if (vaultError) throw vaultError;
  const stored = new Set(((vaultRows ?? []) as Array<{ token_type: string }>).map((entry) => entry.token_type));
  const hasAccessToken = stored.has('access');

  // The refresh token is what keeps the connection alive; the access token renews itself.
  const ends = row.metadata?.refreshTokenExpiresAt;
  const left = typeof ends === 'string' ? Date.parse(ends) - Date.now() : Number.NaN;
  let status: PinterestConnectionSummary['status'] = 'needs_action';
  if (row.status === 'active' && hasAccessToken && stored.has('refresh') && !(left <= 0)) {
    status = left <= WARNING_MS ? 'expiring' : 'active';
  }

  const boardName = row.metadata?.defaultBoardName;
  return {
    configured,
    status,
    accountName: row.platform_account_name,
    boardName: hasAccessToken && typeof boardName === 'string' ? boardName : null,
    hasAccessToken,
  };
}
