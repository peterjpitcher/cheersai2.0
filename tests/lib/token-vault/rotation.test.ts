/**
 * The steps in docs/runbooks/credential-rotation.md, on made-up tokens. After
 * each step every row is read back by the app and by the publish function.
 */

import { randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { decrypt, encrypt, type EncryptedPayload } from '@/lib/token-vault';
import { reencryptAll } from '@/lib/token-vault/reencrypt';
import { decryptVaultToken } from '../../../supabase/functions/publish-queue/vault-decrypt';
import { filteringDb, type Row } from '../../helpers/filtering-db';

const OLD_KEY = randomBytes(32).toString('hex');
const NEW_KEY = randomBytes(32).toString('hex');

function appKeys(vars: { key: string; version: string; v1?: string }) {
  vi.stubEnv('TOKEN_VAULT_KEY', vars.key);
  vi.stubEnv('TOKEN_VAULT_KEY_VERSION', vars.version);
  vi.stubEnv('TOKEN_VAULT_KEY_V1', vars.v1 ?? '');
}

const sealedRow = (id: string, plain: string): Row => {
  const sealed = encrypt(plain);
  return { id, ciphertext: sealed.ciphertext, iv: sealed.iv, tag: sealed.tag, key_version: sealed.keyVersion };
};

const payload = (row: Row): EncryptedPayload => ({
  ciphertext: row.ciphertext as string,
  iv: row.iv as string,
  tag: row.tag as string,
  keyVersion: row.key_version as number,
});

function world() {
  appKeys({ key: OLD_KEY, version: '1' });
  const tables: Record<string, Row[]> = {
    token_vault: [sealedRow('v1', 'page-token'), sealedRow('v2', 'refresh-token')],
    meta_ad_account_tokens: [sealedRow('a1', 'ads-token')],
    management_app_connections: [
      { account_id: 'acc-1', api_key_encrypted: JSON.stringify(encrypt('management-key')) },
      { account_id: 'acc-2', api_key_encrypted: null },
    ],
  };
  const read = () => [
    ...tables.token_vault!.map(payload),
    ...tables.meta_ad_account_tokens!.map(payload),
    JSON.parse(tables.management_app_connections![0]!.api_key_encrypted as string) as EncryptedPayload,
  ];
  return { db: filteringDb(tables), tables, read };
}

const PLAIN = ['page-token', 'refresh-token', 'ads-token', 'management-key'];

const appReads = (rows: EncryptedPayload[]) => rows.map((row) => decrypt(row));
const functionReads = (rows: EncryptedPayload[], key: string) =>
  Promise.all(rows.map(({ keyVersion, ...rest }) => decryptVaultToken({ ...rest, key_version: keyVersion }, key)));

afterEach(() => vi.unstubAllEnvs());

describe('rotating the vault key', () => {
  it('keeps every stored secret readable by the app at each step, and by the sender at both ends', async () => {
    const { db, read } = world();

    // Step 3: the app has the new key, with the old one beside it. Nothing is re-encrypted yet.
    appKeys({ key: NEW_KEY, version: '2', v1: OLD_KEY });
    expect(appReads(read())).toEqual(PLAIN);
    expect(await functionReads(read(), OLD_KEY)).toEqual(PLAIN);

    // Step 4: dry run, then apply.
    const dryRun = await reencryptAll(db.client as never, { apply: false });
    expect(dryRun).toEqual({ changed: 4, current: 0, failed: [], changedMeanwhile: [] });
    expect(read().every((row) => row.keyVersion === 1)).toBe(true);
    expect(await reencryptAll(db.client as never, { apply: true })).toEqual({ changed: 4, current: 0, failed: [], changedMeanwhile: [] });
    expect(appReads(read())).toEqual(PLAIN);

    // Between the re-encrypt and step 5 the function, still on the old key, can read nothing.
    await expect(functionReads(read(), OLD_KEY)).rejects.toThrow();

    // Step 5: the function gets the new key. Step 7: the old one is removed.
    expect(await functionReads(read(), NEW_KEY)).toEqual(PLAIN);
    appKeys({ key: NEW_KEY, version: '2' });
    expect(appReads(read())).toEqual(PLAIN);
    expect(await reencryptAll(db.client as never, { apply: false })).toEqual({ changed: 0, current: 4, failed: [], changedMeanwhile: [] });
  });

  it.each([
    ['the new version is not stated', { key: NEW_KEY, version: '', v1: OLD_KEY }, /TOKEN_VAULT_KEY_VERSION/],
    ['an older version has no key', { key: NEW_KEY, version: '2' }, /TOKEN_VAULT_KEY_V1/],
    ['the old and new keys are the same', { key: OLD_KEY, version: '2', v1: OLD_KEY }, /same/],
  ])('refuses, writing nothing, when %s', async (_label, vars, message) => {
    const { db, read } = world();
    appKeys(vars);
    const before = read();

    await expect(reencryptAll(db.client as never, { apply: true })).rejects.toThrow(message);
    expect(read()).toEqual(before);
  });

  it('lists a row already on the current version that the current key cannot read', async () => {
    const { db } = world();
    appKeys({ key: NEW_KEY, version: '1' });

    const result = await reencryptAll(db.client as never, { apply: false });

    expect(result.current).toBe(0);
    expect(result.failed).toHaveLength(4);
  });

  it('leaves a row that changed while it was working, and says to run again', async () => {
    const { db, tables } = world();
    appKeys({ key: NEW_KEY, version: '2', v1: OLD_KEY });
    const from = db.client.from.bind(db.client);
    const meanwhile = {
      from(table: string) {
        const builder = from(table) as unknown as Record<string, (value: unknown) => unknown>;
        const update = builder.update!;
        builder.update = (value: unknown) => {
          // A reconnect lands between the read and this write.
          if (table === 'meta_ad_account_tokens') tables[table]![0]!.ciphertext = 'newer';
          if (table === 'management_app_connections') tables[table]![0]!.api_key_encrypted = 'newer';
          return update(value);
        };
        return builder;
      },
    };

    const result = await reencryptAll(meanwhile as never, { apply: true });

    expect(result).toEqual({
      changed: 2,
      current: 0,
      failed: [],
      changedMeanwhile: ['meta_ad_account_tokens a1', 'management_app_connections acc-1'],
    });
    expect(tables.meta_ad_account_tokens![0]).toMatchObject({ ciphertext: 'newer', key_version: 1 });
    expect(tables.management_app_connections![0]!.api_key_encrypted).toBe('newer');
  });

  it('names a row it cannot read and leaves it as it was', async () => {
    const { db, tables } = world();
    tables.token_vault![0]!.ciphertext = 'bm90IGEgdG9rZW4=';
    appKeys({ key: NEW_KEY, version: '2', v1: OLD_KEY });

    const result = await reencryptAll(db.client as never, { apply: true });

    expect(result).toEqual({ changed: 3, current: 0, failed: ['token_vault v1'], changedMeanwhile: [] });
    expect(tables.token_vault![0]!.key_version).toBe(1);
  });
});
