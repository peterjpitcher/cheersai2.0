/**
 * What the LinkedIn card on the Connections page shows. Returns null for a
 * brand without the LinkedIn switch, so that brand never sees it, even if a
 * row is stored.
 */

import { requireAuthContext } from '@/lib/auth/server';
import { activeBrandHasLinkedIn } from '@/lib/connections/linkedin-access';
import { LINKEDIN_PROVIDER } from '@/lib/connections/linkedin-messages';
import { isLinkedInConfigured } from '@/lib/connections/linkedin-oauth';

export interface LinkedInConnectionSummary {
  configured: boolean;
  status: 'active' | 'expiring' | 'needs_action';
  organisationName: string | null;
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  tokenExpiresAt: string | null;
}

interface LinkedInRow {
  id: string;
  status: string | null;
  platform_account_name: string | null;
  token_expires_at: string | null;
  metadata?: Record<string, unknown> | null;
}

const WARNING_MS = 7 * 24 * 60 * 60 * 1000;

export async function getLinkedInConnectionSummary(): Promise<LinkedInConnectionSummary | null> {
  const ctx = await requireAuthContext();
  if (!activeBrandHasLinkedIn(ctx)) return null;
  const { supabase, accountId } = ctx;
  const configured = isLinkedInConfigured();
  const none: LinkedInConnectionSummary = {
    configured,
    status: 'needs_action',
    organisationName: null,
    hasAccessToken: false,
    hasRefreshToken: false,
    tokenExpiresAt: null,
  };

  const { data: row, error } = await supabase
    .from('social_connections')
    .select('id, status, platform_account_name, token_expires_at, metadata')
    .eq('account_id', accountId)
    .eq('provider', LINKEDIN_PROVIDER)
    .maybeSingle<LinkedInRow>();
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
  const hasRefreshToken = stored.has('refresh');

  const left = row.token_expires_at ? Date.parse(row.token_expires_at) - Date.now() : Number.NaN;
  let status: LinkedInConnectionSummary['status'] = 'needs_action';
  const ends = row.metadata?.refreshTokenExpiresAt;
  const refreshLapsed = typeof ends === 'string' && Date.parse(ends) <= Date.now();
  if (row.status === 'active' && hasAccessToken && !refreshLapsed) {
    if (hasRefreshToken || left > WARNING_MS) status = 'active';
    else if (left > 0) status = 'expiring';
  }

  return {
    configured,
    status,
    organisationName: row.platform_account_name,
    hasAccessToken,
    hasRefreshToken,
    tokenExpiresAt: row.token_expires_at,
  };
}
