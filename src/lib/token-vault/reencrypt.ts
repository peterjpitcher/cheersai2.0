/**
 * Re-encrypts every stored secret with the current vault key, after the key has
 * been changed (docs/runbooks/credential-rotation.md). The one operation that
 * reads every brand's rows, so it has no account filter.
 *
 * It needs the current key in TOKEN_VAULT_KEY, its version in
 * TOKEN_VAULT_KEY_VERSION and each earlier key in TOKEN_VAULT_KEY_V{N}, and
 * refuses before writing anything without them. Rows already on the current
 * version are read but not written, so it is safe to run again. A row is only
 * written if it still holds what was read.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { readAll } from '@/lib/supabase/paged';

import { decrypt, encrypt } from './index';
import { getCurrentKeyVersion, getKey } from './key-management';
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
  /** Rows replaced by someone else while this ran. Run it again. */
  changedMeanwhile: string[];
}

const TOKEN_TABLES = ['token_vault', 'meta_ad_account_tokens'] as const;
const KEY_TABLE = 'management_app_connections';

interface Stored {
  name: string;
  payload: EncryptedPayload;
  /** Writes only over the value that was read, and returns the rows written. */
  write: (sealed: EncryptedPayload) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
}

async function readStored(db: SupabaseClient, unreadable: string[]): Promise<Stored[]> {
  const stored: Stored[] = [];
  for (const table of TOKEN_TABLES) {
    const { data, error } = await readAll<TokenRow>((from, to) =>
      db.from(table).select('id, ciphertext, iv, tag, key_version').order('id').range(from, to),
    );
    if (error) throw new Error(`${table} could not be read: ${error.message}`);
    for (const row of data) {
      stored.push({
        name: `${table} ${row.id}`,
        payload: { ciphertext: row.ciphertext, iv: row.iv, tag: row.tag, keyVersion: row.key_version },
        write: (sealed) =>
          db
            .from(table)
            .update({ ciphertext: sealed.ciphertext, iv: sealed.iv, tag: sealed.tag, key_version: sealed.keyVersion })
            .eq('id', row.id)
            .eq('ciphertext', row.ciphertext)
            .select('id'),
      });
    }
  }

  // The management app key holds the whole payload as text in one column.
  const { data, error } = await readAll<{ account_id: string; api_key_encrypted: string | null }>((from, to) =>
    db.from(KEY_TABLE).select('account_id, api_key_encrypted').order('account_id').range(from, to),
  );
  if (error) throw new Error(`${KEY_TABLE} could not be read: ${error.message}`);
  for (const row of data) {
    const held = row.api_key_encrypted;
    if (!held) continue;
    const name = `${KEY_TABLE} ${row.account_id}`;
    try {
      stored.push({
        name,
        payload: JSON.parse(held) as EncryptedPayload,
        write: (sealed) =>
          db
            .from(KEY_TABLE)
            .update({ api_key_encrypted: JSON.stringify(sealed) })
            .eq('account_id', row.account_id)
            .eq('api_key_encrypted', held)
            .select('account_id'),
      });
    } catch {
      unreadable.push(name);
    }
  }
  return stored;
}

/** Throws unless the version is stated and every earlier one has its own, different key. */
function assertKeysFor(versions: number[], current: number): void {
  if (!/^[1-9]\d*$/.test(process.env.TOKEN_VAULT_KEY_VERSION ?? '')) {
    throw new Error('Set TOKEN_VAULT_KEY_VERSION to the version of the key in TOKEN_VAULT_KEY.');
  }
  const currentKey = getKey();
  for (const version of new Set(versions)) {
    if (version === current) continue;
    const name = `TOKEN_VAULT_KEY_V${version}`;
    if (getKey(name).equals(currentKey)) {
      throw new Error(`${name} and TOKEN_VAULT_KEY are the same key.`);
    }
  }
}

export async function reencryptAll(db: SupabaseClient, { apply }: { apply: boolean }): Promise<ReencryptResult> {
  const version = getCurrentKeyVersion();
  const result: ReencryptResult = { changed: 0, current: 0, failed: [], changedMeanwhile: [] };
  const stored = await readStored(db, result.failed);
  assertKeysFor(stored.map((row) => row.payload.keyVersion), version);

  for (const { name, payload, write } of stored) {
    try {
      const plain = decrypt(payload);
      if (payload.keyVersion === version) {
        result.current += 1;
        continue;
      }
      if (apply) {
        const { data, error } = await write(encrypt(plain));
        if (error) throw new Error(error.message);
        if (!data?.length) {
          result.changedMeanwhile.push(name);
          continue;
        }
      }
      result.changed += 1;
    } catch {
      // The cause is not kept: it could quote the value being read.
      result.failed.push(name);
    }
  }

  return result;
}
