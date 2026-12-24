import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const logError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logging', () => ({ createLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));

import {
  ALSO_WRITE_PLAIN_API_KEY,
  clearStoredConnectionKey,
  hasStoredKey,
  ManagementKeyDecryptError,
  readStoredConnection,
  writeStoredConnection,
} from '@/lib/management-app/stored-key';
import { decrypt, encrypt, encryptPayload } from '@/lib/token-vault';

const KEY = 'sentinel-management-key-1234';

interface Call {
  method: string;
  args: unknown[];
}

function fakeDb(row: Record<string, unknown> | null, update: { error?: unknown; throws?: boolean } = {}) {
  const calls: Call[] = [];
  const db = {
    from: () => {
      let writing = false;
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'neq', 'is', 'update', 'upsert']) {
        chain[method] = (...args: unknown[]) => {
          calls.push({ method, args });
          if (method === 'update' || method === 'upsert') writing = true;
          return chain;
        };
      }
      chain.maybeSingle = async () => ({ data: row, error: null });
      chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        (writing && update.throws
          ? Promise.reject(new Error(`request failed for ${KEY}`))
          : Promise.resolve({ data: null, error: update.error ?? null })
        ).then(resolve, reject);
      return chain;
    },
  } as unknown as SupabaseClient;
  const written = (method: 'update' | 'upsert') =>
    calls.find((call) => call.method === method)?.args[0] as Record<string, unknown> | undefined;
  return { db, calls, written };
}

const stored = (changes: Record<string, unknown> = {}) => ({
  base_url: 'https://management.example.test',
  enabled: true,
  updated_at: '2026-12-01T10:00:00.000Z',
  api_key: KEY,
  api_key_encrypted: null,
  ...changes,
});

const logged = () => JSON.stringify(logError.mock.calls.map((args) => args.map((arg) => (arg instanceof Error ? [arg.message, arg.stack] : arg))));

beforeEach(() => {
  logError.mockReset();
  vi.stubEnv('TOKEN_VAULT_KEY', '0'.repeat(64));
});
afterEach(() => vi.unstubAllEnvs());

describe('management app key storage', () => {
  it('reads the encrypted value in preference to the plain one, and writes nothing', async () => {
    const { db, written } = fakeDb(stored({ api_key: 'older-key', api_key_encrypted: JSON.stringify(encrypt(KEY)) }));
    const { data } = await readStoredConnection(db, 'account-1');
    expect(data).toEqual({ baseUrl: 'https://management.example.test', enabled: true, apiKey: KEY });
    expect(written('update')).toBeUndefined();
  });

  it('uses a plain value and saves the encrypted copy, only while the row is unchanged', async () => {
    const { db, calls, written } = fakeDb(stored());
    const { data } = await readStoredConnection(db, 'account-1');
    expect(data?.apiKey).toBe(KEY);
    const update = written('update')!;
    expect(Object.keys(update)).toEqual(['api_key_encrypted']);
    const payload = JSON.parse(update.api_key_encrypted as string);
    expect(payload.keyVersion).toBe(1);
    expect(decrypt(payload)).toBe(KEY);
    const filters = calls.slice(calls.findIndex((call) => call.method === 'update') + 1);
    expect(filters).toEqual([
      { method: 'eq', args: ['account_id', 'account-1'] },
      { method: 'is', args: ['api_key_encrypted', null] },
      { method: 'neq', args: ['api_key', ''] },
      { method: 'eq', args: ['updated_at', '2026-12-01T10:00:00.000Z'] },
    ]);
    // Filters travel in the request URL.
    expect(JSON.stringify(calls)).not.toContain(KEY);
  });

  it.each([
    ['returns an error', { error: { code: '42501', message: `denied ${KEY}`, details: `Failing row contains (${KEY})` } }],
    ['throws', { throws: true }],
  ])('still serves the key when saving the copy %s, and logs it without the key', async (_name, failure) => {
    const { db } = fakeDb(stored(), failure);
    const { data, error } = await readStoredConnection(db, 'account-1');
    expect(error).toBeNull();
    expect(data?.apiKey).toBe(KEY);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(KEY);
  });

  it('can be asked not to save the copy', async () => {
    const { db, written } = fakeDb(stored());
    expect((await readStoredConnection(db, 'account-1', { backfill: false })).data?.apiKey).toBe(KEY);
    expect(written('update')).toBeUndefined();
  });

  it('reads a blank plain value as no key and saves nothing', async () => {
    const { db, written } = fakeDb(stored({ api_key: '' }));
    expect((await readStoredConnection(db, 'account-1')).data?.apiKey).toBeNull();
    expect(written('update')).toBeUndefined();
  });

  it.each([
    ['is not JSON', KEY],
    ['was encrypted with another key', JSON.stringify(encryptPayload(KEY, Buffer.alloc(32, 7), 1))],
    ['is missing its parts', '{}'],
  ])('refuses a stored value that %s, without quoting it', async (_name, value) => {
    const { db } = fakeDb(stored({ api_key_encrypted: value }));
    const error = await readStoredConnection(db, 'account-1').then(() => null, (thrown: Error) => thrown);
    expect(error).toBeInstanceOf(ManagementKeyDecryptError);
    expect(`${error!.message} ${error!.stack}`).not.toContain(KEY);
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(KEY);
  });

  it('writes both columns for this release', async () => {
    const { db, written } = fakeDb(null);
    await writeStoredConnection(db, { accountId: 'account-1', baseUrl: 'https://m.example', apiKey: KEY, enabled: true });
    const payload = written('upsert')!;
    expect(ALSO_WRITE_PLAIN_API_KEY).toBe(true);
    expect(payload).toMatchObject({ account_id: 'account-1', api_key: KEY });
    expect(decrypt(JSON.parse(payload.api_key_encrypted as string))).toBe(KEY);
  });

  it('clears both columns', async () => {
    const { db, calls, written } = fakeDb(null);
    await clearStoredConnectionKey(db, 'account-1');
    expect(written('update')).toMatchObject({ api_key: '', api_key_encrypted: null, enabled: false });
    expect(calls).toContainEqual({ method: 'eq', args: ['account_id', 'account-1'] });
  });

  it('knows there is a key from either column', () => {
    expect(hasStoredKey({ api_key: '', api_key_encrypted: '{}' })).toBe(true);
    expect(hasStoredKey({ api_key: 'k', api_key_encrypted: null })).toBe(true);
    expect(hasStoredKey({ api_key: ' ', api_key_encrypted: null })).toBe(false);
  });
});
