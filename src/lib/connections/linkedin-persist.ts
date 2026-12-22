/**
 * Saving a brand's LinkedIn company page. Plain server module, not a
 * "use server" file, so none of it is callable from the browser.
 *
 * Service-role client: every social_connections query carries the account_id;
 * token_vault has no account_id and is reached only through the brand's own
 * connection id. As for Google, a failed save leaves any previous connection
 * as it was.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { LINKEDIN_PROVIDER, LINKEDIN_SCOPES } from '@/lib/connections/linkedin-messages';
import type { LinkedInTokens } from '@/lib/connections/linkedin-oauth';
import { CONNECTION_SAVE_MESSAGES } from '@/lib/connections/messages';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { decrypt, encrypt, type EncryptedPayload } from '@/lib/token-vault';

const logger = createLogger('connections');

type SaveResult = { success: boolean; error?: string };
type TokenType = 'access' | 'refresh';
type Sealed = { access: EncryptedPayload; refresh: EncryptedPayload | null };

interface VaultRow {
  token_type: TokenType;
  ciphertext: string;
  iv: string;
  tag: string;
  key_version: number;
}

const TOKEN_TYPES: readonly TokenType[] = ['access', 'refresh'];

export interface LinkedInConnectionInput {
  accountId: string;
  organisation: { urn: string; name: string };
  tokens: LinkedInTokens;
  memberUrn: string | null;
}

export async function saveLinkedInConnection(
  supabase: SupabaseClient,
  { accountId, organisation, tokens, memberUrn }: LinkedInConnectionInput,
): Promise<SaveResult> {
  const context = { accountId, provider: LINKEDIN_PROVIDER };

  let sealed: Sealed;
  try {
    sealed = { access: encrypt(tokens.accessToken), refresh: tokens.refreshToken ? encrypt(tokens.refreshToken) : null };
  } catch (error) {
    logger.error('LinkedIn tokens could not be encrypted: check TOKEN_VAULT_KEY', toLoggableError(error), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
  }

  const fields = {
    platform_account_id: organisation.urn,
    platform_account_name: organisation.name,
    display_name: organisation.name,
    metadata: {
      organisationUrn: organisation.urn,
      connectedAt: new Date().toISOString(),
      ...(memberUrn ? { memberUrn } : {}),
      ...(tokens.refreshTokenExpiresAt ? { refreshTokenExpiresAt: tokens.refreshTokenExpiresAt } : {}),
    },
    scopes: tokens.scopes.length ? tokens.scopes : [...LINKEDIN_SCOPES],
    token_expires_at: tokens.expiresAt,
  };

  const { data: existing, error: lookupError } = await supabase
    .from('social_connections')
    .select('id')
    .eq('account_id', accountId)
    .eq('provider', LINKEDIN_PROVIDER)
    .maybeSingle<{ id: string }>();
  if (lookupError) {
    logger.error('LinkedIn connection lookup failed', toLoggableError(lookupError), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  let connectionId = existing?.id ?? null;
  if (!connectionId) {
    const { data: created, error: insertError } = await supabase
      .from('social_connections')
      .insert({ account_id: accountId, provider: LINKEDIN_PROVIDER, status: 'needs_action', ...fields })
      .select('id')
      .single<{ id: string }>();
    if (insertError || !created) {
      logger.error('LinkedIn connection insert failed', toLoggableError(insertError ?? 'no row returned'), context);
      return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
    }
    connectionId = created.id;
  }

  const { data: before, error: snapshotError } = await supabase
    .from('token_vault')
    .select('token_type, ciphertext, iv, tag, key_version')
    .eq('social_connection_id', connectionId);
  if (snapshotError) {
    logger.error('could not read the stored LinkedIn tokens before replacing them', toLoggableError(snapshotError), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }
  const snapshot = (before ?? []) as VaultRow[];

  const restore = async (): Promise<void> => {
    for (const tokenType of TOKEN_TYPES) {
      const previous = snapshot.find((row) => row.token_type === tokenType);
      const error = previous ? await upsertVaultRow(supabase, connectionId, previous) : await deleteVaultRow(supabase, connectionId, tokenType);
      if (error) logger.error('could not put back the previous LinkedIn tokens', toLoggableError(error), { ...context, tokenType });
    }
    // A first connection that failed leaves no row behind.
    if (!existing) {
      const { error } = await supabase.from('social_connections').delete().eq('id', connectionId).eq('account_id', accountId);
      if (error) logger.error('could not remove a half-saved LinkedIn connection', toLoggableError(error), context);
    }
  };

  const accessError = await upsertVaultRow(supabase, connectionId, toVaultRow('access', sealed.access));
  const refreshError = accessError
    ? null
    : sealed.refresh
      ? await upsertVaultRow(supabase, connectionId, toVaultRow('refresh', sealed.refresh))
      : // An old refresh token must not outlive the sign-in it belonged to.
        await deleteVaultRow(supabase, connectionId, 'refresh');
  if (accessError || refreshError) {
    logger.error('LinkedIn token vault write failed', toLoggableError(accessError ?? refreshError), context);
    await restore();
    return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
  }

  const { data: updated, error: updateError } = await supabase
    .from('social_connections')
    .update({ ...fields, status: 'active' })
    .eq('id', connectionId)
    .eq('account_id', accountId)
    .select('id');
  if (updateError || !Array.isArray(updated) || updated.length !== 1) {
    logger.error('LinkedIn connection update failed', toLoggableError(updateError ?? 'no row updated'), context);
    await restore();
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  return { success: true };
}

function toVaultRow(tokenType: TokenType, sealed: EncryptedPayload): VaultRow {
  return { token_type: tokenType, ciphertext: sealed.ciphertext, iv: sealed.iv, tag: sealed.tag, key_version: sealed.keyVersion };
}

async function upsertVaultRow(supabase: SupabaseClient, connectionId: string, row: VaultRow): Promise<unknown> {
  const { error } = await supabase
    .from('token_vault')
    .upsert({ social_connection_id: connectionId, ...row }, { onConflict: 'social_connection_id,token_type' });
  return error ?? null;
}

async function deleteVaultRow(supabase: SupabaseClient, connectionId: string, tokenType: TokenType): Promise<unknown> {
  const { error } = await supabase
    .from('token_vault')
    .delete()
    .eq('social_connection_id', connectionId)
    .eq('token_type', tokenType);
  return error ?? null;
}

/** Reads and decrypts one stored token. Null when none is stored; throws on a query or decrypt failure. */
export async function readLinkedInVaultToken(
  supabase: SupabaseClient,
  connectionId: string,
  tokenType: TokenType,
): Promise<string | null> {
  const { data, error } = await supabase
    .from('token_vault')
    .select('ciphertext, iv, tag, key_version')
    .eq('social_connection_id', connectionId)
    .eq('token_type', tokenType)
    .maybeSingle<Omit<VaultRow, 'token_type'>>();
  if (error) throw new Error(`token_vault lookup failed: ${error.message}`);
  if (!data) return null;
  return decrypt({ ciphertext: data.ciphertext, iv: data.iv, tag: data.tag, keyVersion: data.key_version });
}

/** Encrypts and stores one token for an existing connection. Throws on failure. */
export async function writeLinkedInVaultToken(
  supabase: SupabaseClient,
  connectionId: string,
  tokenType: TokenType,
  plaintext: string,
): Promise<void> {
  const error = await upsertVaultRow(supabase, connectionId, toVaultRow(tokenType, encrypt(plaintext)));
  if (error) throw toLoggableError(error);
}
