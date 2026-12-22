/**
 * A valid Pinterest access token for a brand, refreshing it when needed, and
 * the daily renewal of tokens that are getting old. Modelled on
 * ./google-token.ts. Server only. No token or secret is ever logged.
 *
 * Access tokens last 30 days and refresh tokens 60; each refresh returns a new
 * refresh token, which replaces the stored one. A brand not refreshed in time
 * has to connect again, hence the daily job.
 *
 * Parallel refreshes: a refresh claims the connection row with a
 * compare-and-set on the `updated_at` it read; only the winner writes the token
 * vault. Pinterest's pages say a replaced token keeps working until revoked or
 * expired, so the loser's refresh does not break the winner's.
 *
 * The claim and the vault writes are not one transaction. If the row changes
 * between them (the owner reconnecting, say), the vault may hold the old
 * login's tokens, so the connection is marked as needing a reconnect.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { PINTEREST_PROVIDER } from '@/lib/connections/pinterest-messages';
import {
  PinterestTokenError,
  refreshPinterestAccessToken,
  type PinterestClient,
  type PinterestTokens,
} from '@/lib/connections/pinterest-oauth';
import { readPinterestVaultToken, writePinterestVaultToken } from '@/lib/connections/pinterest-persist';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('connections');

export const PINTEREST_REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** The daily job renews anything this close to expiry. */
export const PINTEREST_RENEW_WITHIN_MS = 14 * 24 * 60 * 60 * 1000;

export type PinterestAccessTokenResult =
  | {
      ok: true;
      accessToken: string;
      expiresAt: string;
      refreshed: boolean;
      /** Set when a new token could not be saved: it is good for this call only. */
      persisted?: false;
    }
  | {
      ok: false;
      /**
       * - not_connected: the brand has no Pinterest connection
       * - reconnect_needed: the owner must connect again
       * - try_again: a temporary failure; the connection is left as it is
       */
      reason: 'not_connected' | 'reconnect_needed' | 'try_again';
    };

interface ConnectionRow {
  id: string;
  status: string | null;
  token_expires_at: string | null;
  updated_at: string;
  metadata: Record<string, unknown> | null;
}

export interface PinterestAccessTokenOptions {
  client: PinterestClient;
  /** Ask for a new token even though the stored one has time left. */
  forceRefresh?: boolean;
  now?: Date;
}

/** Milliseconds, or NaN when there is no readable time. */
const time = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : Number.NaN);

export async function getPinterestAccessToken(
  supabase: SupabaseClient,
  accountId: string,
  { client, forceRefresh = false, now = new Date() }: PinterestAccessTokenOptions,
): Promise<PinterestAccessTokenResult> {
  const context: Record<string, unknown> = { accountId, provider: PINTEREST_PROVIDER };

  const { data: connection, error: lookupError } = await supabase
    .from('social_connections')
    .select('id, status, token_expires_at, updated_at, metadata')
    .eq('account_id', accountId)
    .eq('provider', PINTEREST_PROVIDER)
    .maybeSingle<ConnectionRow>();

  if (lookupError) {
    logger.error('Pinterest connection lookup failed', toLoggableError(lookupError), context);
    return { ok: false, reason: 'try_again' };
  }
  if (!connection) return { ok: false, reason: 'not_connected' };
  context.connectionId = connection.id;

  if (connection.status !== 'active' && connection.status !== 'expiring') {
    return { ok: false, reason: 'reconnect_needed' };
  }

  // 1. The stored token, while it has more than the margin left.
  if (!forceRefresh && time(connection.token_expires_at) - now.getTime() > PINTEREST_REFRESH_MARGIN_MS) {
    try {
      const stored = await readPinterestVaultToken(supabase, connection.id, 'access');
      if (stored) {
        return { ok: true, accessToken: stored, expiresAt: connection.token_expires_at as string, refreshed: false };
      }
    } catch (error) {
      logger.error('stored Pinterest access token could not be read', toLoggableError(error), context);
      return { ok: false, reason: 'try_again' };
    }
  }

  // 2. Refresh.
  let refreshToken: string | null;
  try {
    refreshToken = await readPinterestVaultToken(supabase, connection.id, 'refresh');
  } catch (error) {
    logger.error('stored Pinterest refresh token could not be read', toLoggableError(error), context);
    return { ok: false, reason: 'try_again' };
  }

  const lapsed = time(connection.metadata?.refreshTokenExpiresAt) <= now.getTime();
  if (!refreshToken || lapsed) {
    const why = refreshToken ? 'the refresh token has expired' : 'no refresh token is stored';
    return markReconnectNeeded(supabase, accountId, connection, context, why);
  }

  if (!client.clientId || !client.clientSecret) {
    logger.error('Pinterest token refresh skipped: the app is not configured', new Error('missing client'), context);
    return { ok: false, reason: 'try_again' };
  }

  let minted: PinterestTokens;
  try {
    minted = await refreshPinterestAccessToken(refreshToken, client);
  } catch (error) {
    if (error instanceof PinterestTokenError && error.kind === 'invalid_grant') {
      // Another refresh may have used the token first and stored a newer one.
      const newer = await storedByAnotherRefresh(supabase, accountId, connection, context, now);
      if (newer) return newer;
      return markReconnectNeeded(supabase, accountId, connection, context, 'Pinterest refused the refresh token');
    }
    logger.warn('Pinterest token refresh failed, will be retried', {
      ...context,
      kind: error instanceof PinterestTokenError ? error.kind : 'unexpected',
      status: error instanceof PinterestTokenError ? error.status : null,
      code: error instanceof PinterestTokenError ? error.code : null,
    });
    return { ok: false, reason: 'try_again' };
  }

  const result: PinterestAccessTokenResult = {
    ok: true,
    accessToken: minted.accessToken,
    expiresAt: minted.expiresAt,
    refreshed: true,
  };

  // 3. Claim the row, passing `updated_at` back exactly as it was read.
  const { data: claimed, error: claimError } = await supabase
    .from('social_connections')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', connection.id)
    .eq('account_id', accountId)
    .eq('updated_at', connection.updated_at)
    .select('id, updated_at');

  if (claimError) {
    logger.error('could not claim the Pinterest connection to store a refreshed token', toLoggableError(claimError), context);
    return { ...result, persisted: false };
  }
  const claim = Array.isArray(claimed) && claimed.length === 1 ? (claimed[0] as { updated_at: string }) : null;
  // Someone else refreshed, reconnected or disconnected meanwhile: theirs stays.
  if (!claim) return result;

  // 4. The new refresh token first: it is the one that keeps the brand connected.
  let vaultWritten = false;
  try {
    if (minted.refreshToken) {
      await writePinterestVaultToken(supabase, connection.id, 'refresh', minted.refreshToken);
      vaultWritten = true;
    }
    await writePinterestVaultToken(supabase, connection.id, 'access', minted.accessToken);
  } catch (error) {
    logger.error('refreshed Pinterest token could not be stored', toLoggableError(error), context);
    // The stored access token is no longer to be trusted: the next call refreshes.
    const { data: staled, error: staleError } = await supabase
      .from('social_connections')
      .update({ token_expires_at: new Date().toISOString() })
      .eq('id', connection.id)
      .eq('account_id', accountId)
      .eq('updated_at', claim.updated_at)
      .select('id');
    if (staleError) {
      logger.error('could not mark the stored Pinterest token as out of date', toLoggableError(staleError), context);
    } else if (vaultWritten && !staled?.length) {
      return markOverwritten(supabase, accountId, connection.id, context);
    }
    return { ...result, persisted: false };
  }

  // 5. Record the new expiries. The metadata is merged: an update replaces the whole column.
  const { data: recorded, error: expiryError } = await supabase
    .from('social_connections')
    .update({
      token_expires_at: minted.expiresAt,
      metadata: {
        ...(connection.metadata ?? {}),
        ...(minted.refreshTokenExpiresAt ? { refreshTokenExpiresAt: minted.refreshTokenExpiresAt } : {}),
      },
    })
    .eq('id', connection.id)
    .eq('account_id', accountId)
    .eq('updated_at', claim.updated_at)
    .select('id');

  if (expiryError) {
    logger.error('could not record the refreshed Pinterest token expiry', toLoggableError(expiryError), context);
  } else if (!recorded?.length) {
    return markOverwritten(supabase, accountId, connection.id, context);
  }

  return result;
}

/**
 * After a refused refresh: what to answer if the row changed since it was read.
 * A moved expiry means a newer token is stored, so that is used; any other
 * change means try again. Null when the row is as it was read.
 */
async function storedByAnotherRefresh(
  supabase: SupabaseClient,
  accountId: string,
  read: ConnectionRow,
  context: Record<string, unknown>,
  now: Date,
): Promise<PinterestAccessTokenResult | null> {
  const { data: current, error } = await supabase
    .from('social_connections')
    .select('id, status, token_expires_at, updated_at, metadata')
    .eq('id', read.id)
    .eq('account_id', accountId)
    .maybeSingle<ConnectionRow>();
  if (error || !current) {
    if (error) logger.error('could not re-read the Pinterest connection', toLoggableError(error), context);
    return { ok: false, reason: 'try_again' };
  }
  const expiryMoved = current.token_expires_at !== read.token_expires_at;
  if (!expiryMoved && current.updated_at === read.updated_at) return null;

  if (
    expiryMoved &&
    (current.status === 'active' || current.status === 'expiring') &&
    time(current.token_expires_at) - now.getTime() > PINTEREST_REFRESH_MARGIN_MS
  ) {
    try {
      const stored = await readPinterestVaultToken(supabase, current.id, 'access');
      if (stored) {
        return { ok: true, accessToken: stored, expiresAt: current.token_expires_at as string, refreshed: false };
      }
    } catch (readError) {
      logger.error('stored Pinterest access token could not be read', toLoggableError(readError), context);
    }
  }
  return { ok: false, reason: 'try_again' };
}

/**
 * For a row that changed after the claim, once this refresh had written to the
 * vault: the stored tokens may now belong to an earlier login. Marked whatever
 * the row's `updated_at` says; a deleted row simply matches nothing. The new
 * token is not handed back, as it may not be this connection's login.
 */
async function markOverwritten(
  supabase: SupabaseClient,
  accountId: string,
  connectionId: string,
  context: Record<string, unknown>,
): Promise<PinterestAccessTokenResult> {
  logger.error(
    'Pinterest connection changed while a refreshed token was being stored: marked for reconnection',
    new Error('connection changed during token refresh'),
    context,
  );
  const { error } = await supabase
    .from('social_connections')
    .update({ status: 'needs_action' })
    .eq('id', connectionId)
    .eq('account_id', accountId);
  if (error) {
    logger.error('could not mark an overwritten Pinterest connection for reconnection', toLoggableError(error), context);
  }
  return { ok: false, reason: 'reconnect_needed' };
}

/**
 * Marks the connection needs_action, only if it has not changed since it was
 * read. When it has (another run refreshed or the owner reconnected), the
 * answer is to try again.
 */
async function markReconnectNeeded(
  supabase: SupabaseClient,
  accountId: string,
  connection: ConnectionRow,
  context: Record<string, unknown>,
  why: string,
): Promise<PinterestAccessTokenResult> {
  const { data, error } = await supabase
    .from('social_connections')
    .update({ status: 'needs_action' })
    .eq('id', connection.id)
    .eq('account_id', accountId)
    .eq('updated_at', connection.updated_at)
    .select('id');

  if (error) {
    logger.error('could not mark the Pinterest connection as needing a reconnect', toLoggableError(error), context);
    return { ok: false, reason: 'reconnect_needed' };
  }
  if (!Array.isArray(data) || data.length !== 1) return { ok: false, reason: 'try_again' };
  logger.warn('Pinterest connection needs to be reconnected', { ...context, why });
  return { ok: false, reason: 'reconnect_needed' };
}

export interface PinterestRefreshDueSummary {
  /** Active Pinterest connections looked at. */
  checked: number;
  /** Of those, the ones close enough to expiry to renew. */
  due: number;
  refreshed: number;
  reconnectNeeded: number;
  failed: number;
}

/**
 * For a daily job: renews every active connection whose access or refresh token
 * is within 14 days of expiry. One brand's failure never stops the others.
 * Throws only when the connections cannot be listed.
 */
export async function refreshPinterestTokensDue(
  deps: { db: SupabaseClient; client: PinterestClient },
  now: Date = new Date(),
): Promise<PinterestRefreshDueSummary> {
  // Across every brand on purpose (a system job); each refresh is scoped by account_id.
  const { data, error } = await deps.db
    .from('social_connections')
    .select('account_id, token_expires_at, metadata')
    .eq('provider', PINTEREST_PROVIDER)
    .in('status', ['active', 'expiring']);
  if (error) throw new Error(`Pinterest connections lookup failed: ${error.message}`);

  const rows = (data ?? []) as Array<{
    account_id: string;
    token_expires_at: string | null;
    metadata: Record<string, unknown> | null;
  }>;
  const summary: PinterestRefreshDueSummary = { checked: rows.length, due: 0, refreshed: 0, reconnectNeeded: 0, failed: 0 };
  const horizon = now.getTime() + PINTEREST_RENEW_WITHIN_MS;

  for (const row of rows) {
    const accessExpiry = time(row.token_expires_at);
    // No recorded access expiry counts as due.
    const due = !(accessExpiry > horizon) || time(row.metadata?.refreshTokenExpiresAt) <= horizon;
    if (!due) continue;
    summary.due += 1;
    try {
      const outcome = await getPinterestAccessToken(deps.db, row.account_id, {
        client: deps.client,
        forceRefresh: true,
        now,
      });
      if (outcome.ok && outcome.persisted === false) summary.failed += 1;
      else if (outcome.ok) summary.refreshed += 1;
      else if (outcome.reason === 'reconnect_needed') summary.reconnectNeeded += 1;
      else summary.failed += 1;
    } catch (error) {
      summary.failed += 1;
      logger.error('Pinterest daily token refresh failed for a brand', toLoggableError(error), {
        accountId: row.account_id,
        provider: PINTEREST_PROVIDER,
      });
    }
  }
  return summary;
}
