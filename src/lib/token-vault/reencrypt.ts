/**
 * Re-encrypts every stored secret with the current vault key, after the key has
 * been changed (docs/runbooks/credential-rotation.md). The one operation that
 * reads every brand's rows, so it has no account filter.
 *
 * It needs the current key in TOKEN_VAULT_KEY, its version in
 * TOKEN_VAULT_KEY_VERSION and each earlier key in TOKEN_VAULT_KEY_V{N}. Rows
 * already on the current version are left alone, so it is safe to run again.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { readAll } from '@/lib/supabase/paged';

import { decrypt, encrypt } from './index';
import { getCurrentKeyVersion } from './key-management';
import type { EncryptedPayload } from './types';

interface TokenRow {
  id: string;
  ciphertext: string;
  iv: string;
  tag: string;
  key_version: number;
}

export interface ReencryptResult {
  /** Rows moved to the current key, or that would be in a dry run. */
  changed: number;
  /** Rows already on it. */
  current: number;
  /** `table id` of each row that could not be read or written. */
  failed: string[];
}

const TOKEN_TABLES = ['token_vault', 'meta_ad_account_tokens'] as const;
const KEY_TABLE = 'management_app_connections';

export async function reencryptAll(db: SupabaseClient, { apply }: { apply: boolean }): Promise<ReencryptResult> {
  const version = getCurrentKeyVersion();
  const result: ReencryptResult = { changed: 0, current: 0, failed: [] };

  const move = async (
    name: string,
    payload: EncryptedPayload,
    write: (sealed: EncryptedPayload) => PromiseLike<{ error: { message: string } | null }>,
  ): Promise<void> => {
    if (payload.keyVersion === version) {
      result.current += 1;
      return;
    }
    try {
      const sealed = encrypt(decrypt(payload));
      if (apply) {
        const { error } = await write(sealed);
        if (error) throw new Error(error.message);
      }
      result.changed += 1;
    } catch {
      // The cause is not kept: it could quote the value being read.
      result.failed.push(name);
    }
  };

  for (const table of TOKEN_TABLES) {
    const { data, error } = await readAll<TokenRow>((from, to) =>
      db.from(table).select('id, ciphertext, iv, tag, key_version').order('id').range(from, to),
    );
    if (error) throw new Error(`${table} could not be read: ${error.message}`);
    for (const row of data) {
      await move(
        `${table} ${row.id}`,
        { ciphertext: row.ciphertext, iv: row.iv, tag: row.tag, keyVersion: row.key_version },
        (sealed) =>
          db
            .from(table)
            .update({ ciphertext: sealed.ciphertext, iv: sealed.iv, tag: sealed.tag, key_version: sealed.keyVersion })
            .eq('id', row.id),
      );
    }
  }

  // The management app key holds the whole payload as text in one column.
  const { data, error } = await readAll<{ account_id: string; api_key_encrypted: string | null }>((from, to) =>
    db.from(KEY_TABLE).select('account_id, api_key_encrypted').order('account_id').range(from, to),
  );
  if (error) throw new Error(`${KEY_TABLE} could not be read: ${error.message}`);
  for (const row of data) {
    if (!row.api_key_encrypted) continue;
    const name = `${KEY_TABLE} ${row.account_id}`;
    let payload: EncryptedPayload;
    try {
      payload = JSON.parse(row.api_key_encrypted) as EncryptedPayload;
    } catch {
      result.failed.push(name);
      continue;
    }
    await move(name, payload, (sealed) =>
      db.from(KEY_TABLE).update({ api_key_encrypted: JSON.stringify(sealed) }).eq('account_id', row.account_id),
    );
  }

  return result;
}
