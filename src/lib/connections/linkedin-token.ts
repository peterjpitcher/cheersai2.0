/**
 * A usable LinkedIn access token for a brand's connection, in the shape of
 * ./google-token.ts. Server only. No token, code or secret is ever logged.
 *
 * The stored token is used until five minutes before it expires. After that it
 * is refreshed, if LinkedIn gave a refresh token (not every app gets one);
 * otherwise, or when LinkedIn refuses the refresh, the connection is marked
 * needs_action and the owner signs in again.
 *
 * Parallel refreshes: a compare-and-set on the row's updated_at picks one
 * winner to store the result.
 *
 * The caller checks the brand's LinkedIn switch.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { LINKEDIN_PROVIDER } from '@/lib/connections/linkedin-messages';
import { isLinkedInConfigured, LinkedInTokenError, refreshLinkedInToken } from '@/lib/connections/linkedin-oauth';
import { readLinkedInVaultToken, writeLinkedInVaultToken } from '@/lib/connections/linkedin-persist';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('connections');

export const LINKEDIN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export type LinkedInAccessTokenResult =
  | { ok: true; accessToken: string; expiresAt: string; refreshed: boolean }
  | { ok: false; reason: 'not_connected' | 'reconnect_needed' | 'try_again' };

interface ConnectionRow {
  id: string;
  status: string | null;
  token_expires_at: string | null;
  updated_at: string;
}

export async function getLinkedInAccessToken(
  supabase: SupabaseClient,
  accountId: string,
  options: { forceRefresh?: boolean } = {},
): Promise<LinkedInAccessTokenResult> {
  const context: Record<string, unknown> = { accountId, provider: LINKEDIN_PROVIDER };

  const { data: connection, error: lookupError } = await supabase
    .from('social_connections')
    .select('id, status, token_expires_at, updated_at')
    .eq('account_id', accountId)
    .eq('provider', LINKEDIN_PROVIDER)
    .maybeSingle<ConnectionRow>();
  if (lookupError) {
    logger.error('LinkedIn connection lookup failed', toLoggableError(lookupError), context);
    return { ok: false, reason: 'try_again' };
  }
  if (!connection) return { ok: false, reason: 'not_connected' };
  context.connectionId = connection.id;
  if (connection.status !== 'active' && connection.status !== 'expiring') return { ok: false, reason: 'reconnect_needed' };

  const expiresAtMs = connection.token_expires_at ? Date.parse(connection.token_expires_at) : Number.NaN;
  if (!options.forceRefresh && connection.token_expires_at && expiresAtMs - Date.now() > LINKEDIN_REFRESH_MARGIN_MS) {
    try {
      const stored = await readLinkedInVaultToken(supabase, connection.id, 'access');
      if (stored) return { ok: true, accessToken: stored, expiresAt: connection.token_expires_at, refreshed: false };
    } catch (error) {
      logger.error('stored LinkedIn access token could not be read', toLoggableError(error), context);
      return { ok: false, reason: 'try_again' };
    }
  }

  let refreshToken: string | null;
  try {
    refreshToken = await readLinkedInVaultToken(supabase, connection.id, 'refresh');
  } catch (error) {
    logger.error('stored LinkedIn refresh token could not be read', toLoggableError(error), context);
    return { ok: false, reason: 'try_again' };
  }
  if (!refreshToken) {
    await markReconnectNeeded(supabase, accountId, connection, context, 'the access token has run out and there is no refresh token');
    return { ok: false, reason: 'reconnect_needed' };
  }
  if (!isLinkedInConfigured()) {
    logger.error('LinkedIn token refresh skipped: the OAuth client is not configured', new Error('missing client'), context);
    return { ok: false, reason: 'try_again' };
  }

  let minted: Awaited<ReturnType<typeof refreshLinkedInToken>>;
  try {
    minted = await refreshLinkedInToken(refreshToken);
  } catch (error) {
    if (error instanceof LinkedInTokenError && error.kind === 'refused') {
      await markReconnectNeeded(supabase, accountId, connection, context, 'LinkedIn refused the refresh token');
      return { ok: false, reason: 'reconnect_needed' };
    }
    logger.warn('LinkedIn token refresh failed, will be retried', {
      ...context,
      kind: error instanceof LinkedInTokenError ? error.kind : 'unexpected',
      status: error instanceof LinkedInTokenError ? error.status : null,
    });
    return { ok: false, reason: 'try_again' };
  }

  const result: LinkedInAccessTokenResult = { ok: true, accessToken: minted.accessToken, expiresAt: minted.expiresAt, refreshed: true };

  // `updated_at` is passed back exactly as read; a trigger stamps the new value.
  const { data: claimed, error: claimError } = await supabase
    .from('social_connections')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', connection.id)
    .eq('account_id', accountId)
    .eq('updated_at', connection.updated_at)
    .select('id, updated_at');
  if (claimError) {
    logger.error('could not claim the LinkedIn connection to store a refreshed token', toLoggableError(claimError), context);
    return result;
  }
  const claim = Array.isArray(claimed) && claimed.length === 1 ? (claimed[0] as { updated_at: string }) : null;
  if (!claim) return result;

  try {
    await writeLinkedInVaultToken(supabase, connection.id, 'access', minted.accessToken);
    if (minted.refreshToken) await writeLinkedInVaultToken(supabase, connection.id, 'refresh', minted.refreshToken);
  } catch (error) {
    logger.error('refreshed LinkedIn token could not be stored', toLoggableError(error), context);
    return result;
  }

  const { error: expiryError } = await supabase
    .from('social_connections')
    .update({ token_expires_at: minted.expiresAt })
    .eq('id', connection.id)
    .eq('account_id', accountId)
    .eq('updated_at', claim.updated_at);
  if (expiryError) logger.error('could not record the refreshed LinkedIn token expiry', toLoggableError(expiryError), context);

  return result;
}

/** Marks the connection needs_action, only if it has not changed since it was read. */
async function markReconnectNeeded(
  supabase: SupabaseClient,
  accountId: string,
  connection: ConnectionRow,
  context: Record<string, unknown>,
  why: string,
): Promise<void> {
  const { data, error } = await supabase
    .from('social_connections')
    .update({ status: 'needs_action' })
    .eq('id', connection.id)
    .eq('account_id', accountId)
    .eq('updated_at', connection.updated_at)
    .select('id');
  if (error) {
    logger.error('could not mark the LinkedIn connection as needing a reconnect', toLoggableError(error), context);
    return;
  }
  if (Array.isArray(data) && data.length === 1) logger.warn('LinkedIn connection needs to be reconnected', { ...context, why });
}
