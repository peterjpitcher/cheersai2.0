import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readPinterestVaultToken, savePinterestConnection } from '@/lib/connections/pinterest-persist';

import { ACCOUNT, InMemoryPinterestDb, OTHER_ACCOUNT } from '../platform-send/pinterest/test-db';

let db: InMemoryPinterestDb;

const choice = (suffix: string) => ({
  accountId: ACCOUNT,
  account: { id: '999', username: 'planandorganise', accountType: 'BUSINESS' },
  board: { id: '123', name: 'Planning' },
  tokens: {
    accessToken: `access-${suffix}`,
    refreshToken: `refresh-${suffix}`,
    expiresAt: '2027-01-20T10:00:00.000Z',
    refreshTokenExpiresAt: '2027-02-19T10:00:00.000Z',
    scopes: ['boards:read'],
  },
});

beforeEach(() => {
  vi.stubEnv('TOKEN_VAULT_KEY', randomBytes(32).toString('hex'));
  db = new InMemoryPinterestDb();
  db.seed('accounts', [{ id: ACCOUNT }, { id: OTHER_ACCOUNT }]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const rows = () => db.rows('social_connections');

describe('savePinterestConnection', () => {
  it('stores the row and both tokens, encrypted', async () => {
    await expect(savePinterestConnection(db.client(), choice('one'))).resolves.toEqual({ success: true });

    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      account_id: ACCOUNT,
      provider: 'pinterest',
      status: 'active',
      platform_account_id: '999',
      platform_account_name: 'planandorganise',
      display_name: 'planandorganise',
      scopes: ['boards:read'],
      token_expires_at: '2027-01-20T10:00:00.000Z',
      metadata: {
        defaultBoardId: '123',
        defaultBoardName: 'Planning',
        refreshTokenExpiresAt: '2027-02-19T10:00:00.000Z',
        accountType: 'BUSINESS',
      },
    });
    expect((rows()[0].metadata as Record<string, unknown>).connectedAt).toEqual(expect.any(String));
    expect(JSON.stringify([rows(), db.rows('token_vault')])).not.toMatch(/access-one|refresh-one/);
    const id = rows()[0].id as string;
    await expect(readPinterestVaultToken(db.client(), id, 'refresh')).resolves.toBe('refresh-one');
  });

  it('replaces the tokens on reconnect', async () => {
    await savePinterestConnection(db.client(), choice('one'));
    await savePinterestConnection(db.client(), choice('two'));
    expect(rows()).toHaveLength(1);
    await expect(readPinterestVaultToken(db.client(), rows()[0].id as string, 'access')).resolves.toBe('access-two');
  });

  it('removes a first connection whose tokens cannot be stored', async () => {
    db.fail('token_vault', 'upsert');
    const result = await savePinterestConnection(db.client(), choice('one'));
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
    expect(rows()).toHaveLength(0);
  });

  it('keeps the previous tokens when a reconnect fails', async () => {
    await savePinterestConnection(db.client(), choice('one'));
    db.fail('social_connections', 'update');
    const result = await savePinterestConnection(db.client(), choice('two'));
    expect(result.success).toBe(false);
    await expect(readPinterestVaultToken(db.client(), rows()[0].id as string, 'access')).resolves.toBe('access-one');
  });
});
