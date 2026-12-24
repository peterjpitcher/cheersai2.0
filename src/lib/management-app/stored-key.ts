/**
 * The only place that reads or writes the management app API key
 * (management_app_connections). Server code only: it uses the token vault.
 * No `server-only` import, because the ops scripts load it too.
 *
 * The key is stored in api_key_encrypted as the JSON of a token vault payload
 * (AES-256-GCM, with its key version). api_key is the older plain column.
 * supabase/functions/publish-queue/tournament-freshness.ts reads the same two
 * columns in Deno.
 *
 * Nothing here may put the key, or a stored value, into a log or an error.
 */
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';

import { createLogger } from '@/lib/logging';
import { decrypt, encrypt, type EncryptedPayload } from '@/lib/token-vault';

/**
 * While true, a save writes both columns, so rolling the app back still works.
 * Set to false in the next release: saves then write only the encrypted value
 * and blank the plain one (api_key is NOT NULL).
 */
export const ALSO_WRITE_PLAIN_API_KEY = true;

const TABLE = 'management_app_connections';

/** For a select that only needs to know whether there is a key (see hasStoredKey). */
export const STORED_KEY_COLUMNS = 'api_key, api_key_encrypted';

export const MANAGEMENT_KEY_DECRYPT_MESSAGE =
  'The stored management app API key could not be decrypted. Type the key again in Settings and save.';

export class ManagementKeyDecryptError extends Error {
  constructor() {
    super(MANAGEMENT_KEY_DECRYPT_MESSAGE);
    this.name = 'ManagementKeyDecryptError';
  }
}

interface KeyColumns {
  api_key?: string | null;
  api_key_encrypted?: string | null;
}

interface StoredRow extends KeyColumns {
  base_url: string;
  enabled: boolean;
  updated_at: string;
}

export interface StoredConnection {
  baseUrl: string;
  enabled: boolean;
  /** The plain key, or null when none is stored. */
  apiKey: string | null;
}

const logger = createLogger('management-app-key');

export function hasStoredKey(row: KeyColumns | null | undefined): boolean {
  return Boolean(row?.api_key_encrypted || row?.api_key?.trim());
}

/**
 * A brand's connection with its key. A database error comes back in `error`, as
 * from Supabase, for the caller to handle. A stored key that cannot be decrypted
 * throws ManagementKeyDecryptError: it is never treated as "not connected".
 *
 * A key held only in the plain column is also saved encrypted, unless `backfill`
 * is false. Scripts pass false: they run with a local vault key, which may not
 * be the one production decrypts with.
 */
export async function readStoredConnection(
  db: SupabaseClient,
  accountId: string,
  { backfill = true }: { backfill?: boolean } = {},
): Promise<{ data: StoredConnection | null; error: PostgrestError | null }> {
  const { data, error } = await db
    .from(TABLE)
    .select(`base_url, enabled, updated_at, ${STORED_KEY_COLUMNS}`)
    .eq('account_id', accountId)
    .maybeSingle<StoredRow>();
  if (error || !data) return { data: null, error };

  let apiKey: string | null;
  if (data.api_key_encrypted) {
    apiKey = decryptStored(data.api_key_encrypted, accountId);
  } else {
    apiKey = data.api_key?.trim() || null;
    if (apiKey && backfill) await saveEncryptedCopy(db, accountId, apiKey, data.updated_at);
  }

  return { data: { baseUrl: data.base_url, enabled: data.enabled, apiKey }, error: null };
}

/** Creates or replaces a brand's connection. Chain .select() on the result as needed. */
export function writeStoredConnection(
  db: SupabaseClient,
  input: { accountId: string; baseUrl: string; apiKey: string; enabled: boolean },
) {
  return db.from(TABLE).upsert(
    {
      account_id: input.accountId,
      base_url: input.baseUrl,
      api_key: ALSO_WRITE_PLAIN_API_KEY ? input.apiKey : '',
      api_key_encrypted: encryptKey(input.apiKey),
      enabled: input.enabled,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'account_id' },
  );
}

/** Removes a brand's key and switches the connection off (offboarding). */
export async function clearStoredConnectionKey(
  db: SupabaseClient,
  accountId: string,
): Promise<{ error: PostgrestError | null }> {
  // api_key is NOT NULL; a blank key reads as "not configured".
  const { error } = await db
    .from(TABLE)
    .update({ api_key: '', api_key_encrypted: null, enabled: false, updated_at: new Date().toISOString() })
    .eq('account_id', accountId);
  return { error };
}

function encryptKey(apiKey: string): string {
  return JSON.stringify(encrypt(apiKey));
}

function decryptStored(stored: string, accountId: string): string {
  try {
    const value = decrypt(JSON.parse(stored) as EncryptedPayload).trim();
    if (value) return value;
  } catch {
    // The cause is not logged: a parse error quotes the text it was given.
  }
  logger.error('the stored management app key could not be decrypted', undefined, { accountId });
  throw new ManagementKeyDecryptError();
}

/**
 * Best effort: the caller already has the key, so a failure is logged and no
 * more. The write applies only while there is still no encrypted value and the
 * row is as it was read (every save and clear moves updated_at). The key is not
 * used as a filter, because filters travel in the request URL.
 */
async function saveEncryptedCopy(
  db: SupabaseClient,
  accountId: string,
  apiKey: string,
  updatedAt: string,
): Promise<void> {
  let code: string | null = null;
  try {
    const { error } = await db
      .from(TABLE)
      .update({ api_key_encrypted: encryptKey(apiKey) })
      .eq('account_id', accountId)
      .is('api_key_encrypted', null)
      .neq('api_key', '')
      .eq('updated_at', updatedAt);
    if (!error) return;
    // Only the code: a database message or detail can quote the row.
    code = error.code ?? null;
  } catch {
    // Logged below, without the cause.
  }
  logger.error('the encrypted copy of the management app key could not be saved', undefined, { accountId, code });
}
