import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readPinterestVaultToken, savePinterestConnection, writePinterestVaultToken } from '@/lib/connections/pinterest-persist';
import { getPinterestAccessToken, refreshPinterestTokensDue } from '@/lib/connections/pinterest-token';

import {
  ACCOUNT,
  CONNECTION,
  InMemoryPinterestDb,
  OTHER_ACCOUNT,
  OTHER_CONNECTION,
  jsonResponse,
} from '../platform-send/pinterest/test-db';

const CLIENT = { clientId: 'app-id', clientSecret: 'app-secret' };
const DAY = 24 * 60 * 60 * 1000;
const fetchMock = vi.fn();
let db: InMemoryPinterestDb;

const inDays = (days: number): string => new Date(Date.now() + days * DAY).toISOString();

async function seed({
  account = ACCOUNT,
  id = CONNECTION,
  accessDays = 20,
  refreshDays = 50,
  status = 'active',
  refresh = 'old-refresh' as string | null,
} = {}) {
  db.seed('social_connections', [
    {
      id,
      account_id: account,
      provider: 'pinterest',
      status,
      token_expires_at: inDays(accessDays),
      metadata: { defaultBoardId: '123', defaultBoardName: 'Planning', refreshTokenExpiresAt: inDays(refreshDays) },
      updated_at: '2026-11-01T09:00:00.123456+00:00',
    },
  ]);
  await writePinterestVaultToken(db.client(), id, 'access', 'old-access');
  if (refresh) await writePinterestVaultToken(db.client(), id, 'refresh', refresh);
}

const minted = () =>
  jsonResponse({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 2592000, refresh_token_expires_in: 5184000 });

const row = (id = CONNECTION) => db.rows('social_connections').find((entry) => entry.id === id)!;
const stored = (type: 'access' | 'refresh', id = CONNECTION) => readPinterestVaultToken(db.client(), id, type);
const get = (options: { forceRefresh?: boolean } = {}) =>
  getPinterestAccessToken(db.client(), ACCOUNT, { client: CLIENT, ...options });

beforeEach(() => {
  vi.stubEnv('TOKEN_VAULT_KEY', randomBytes(32).toString('hex'));
  db = new InMemoryPinterestDb();
  db.seed('accounts', [{ id: ACCOUNT }, { id: OTHER_ACCOUNT }]);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  const logged = [console.error, console.warn, console.log].flatMap((fn) => vi.mocked(fn).mock.calls.flat()).map(String);
  expect(logged.join('\n')).not.toMatch(/old-access|old-refresh|new-access|new-refresh|app-secret/);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('getPinterestAccessToken', () => {
  it('uses the stored token while it has time left', async () => {
    await seed();
    await expect(get()).resolves.toMatchObject({ ok: true, accessToken: 'old-access', refreshed: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes within the margin, rotates both tokens and keeps the board', async () => {
    await seed({ accessDays: 0.001 });
    fetchMock.mockResolvedValueOnce(minted());
    await expect(get()).resolves.toMatchObject({ ok: true, accessToken: 'new-access', refreshed: true });
    await expect(stored('refresh')).resolves.toBe('new-refresh');
    await expect(stored('access')).resolves.toBe('new-access');
    const metadata = row().metadata as Record<string, string>;
    expect(metadata).toMatchObject({ defaultBoardId: '123', defaultBoardName: 'Planning' });
    expect(Date.parse(metadata.refreshTokenExpiresAt) - Date.now()).toBeGreaterThan(59 * DAY);
    expect(Date.parse(row().token_expires_at as string) - Date.now()).toBeGreaterThan(29 * DAY);
  });

  it('stores nothing when someone else changed the row during the refresh', async () => {
    await seed();
    fetchMock.mockImplementationOnce(async () => {
      await db.client().from('social_connections').update({ display_name: 'x' }).eq('id', CONNECTION);
      return minted();
    });
    await expect(get({ forceRefresh: true })).resolves.toMatchObject({ ok: true, accessToken: 'new-access' });
    await expect(stored('refresh')).resolves.toBe('old-refresh');
  });

  it('marks needs_action when the refresh is refused', async () => {
    await seed();
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 1, message: 'no' }, 400));
    await expect(get({ forceRefresh: true })).resolves.toEqual({ ok: false, reason: 'reconnect_needed' });
    expect(row().status).toBe('needs_action');
  });

  it('leaves the connection alone when a refused refresh raced with another write', async () => {
    await seed();
    fetchMock.mockImplementationOnce(async () => {
      await db.client().from('social_connections').update({ display_name: 'x' }).eq('id', CONNECTION);
      return jsonResponse({ code: 1 }, 400);
    });
    await expect(get({ forceRefresh: true })).resolves.toEqual({ ok: false, reason: 'try_again' });
    expect(row().status).toBe('active');
  });

  it('uses the newer token another refresh stored when its own is refused', async () => {
    await seed();
    fetchMock.mockImplementationOnce(async () => {
      await writePinterestVaultToken(db.client(), CONNECTION, 'access', 'winner-access');
      await db.client().from('social_connections').update({ token_expires_at: inDays(30) }).eq('id', CONNECTION);
      return jsonResponse({ code: 1 }, 400);
    });
    await expect(get({ forceRefresh: true })).resolves.toMatchObject({ ok: true, accessToken: 'winner-access', refreshed: false });
    expect(row().status).toBe('active');
  });

  it('says when a new token could not be saved, and refreshes again next time', async () => {
    await seed({ accessDays: 20 });
    db.fail('token_vault', 'upsert');
    fetchMock.mockResolvedValueOnce(minted());
    await expect(get({ forceRefresh: true })).resolves.toMatchObject({ ok: true, accessToken: 'new-access', persisted: false });
    expect(Date.parse(row().token_expires_at as string)).toBeLessThanOrEqual(Date.now());
  });

  it('says when the row could not be claimed to save a new token', async () => {
    await seed();
    db.fail('social_connections', 'update');
    fetchMock.mockResolvedValueOnce(minted());
    await expect(get({ forceRefresh: true })).resolves.toMatchObject({ ok: true, persisted: false });
    await expect(stored('refresh')).resolves.toBe('old-refresh');
  });

  /**
   * The database client, with `meanwhile` run once just before the refresh's
   * nth token_vault write: after it has claimed the row.
   */
  function interruptedAt(write: number, meanwhile: () => Promise<void>) {
    const real = db.client();
    let writes = 0;
    return {
      from(table: string) {
        const query = real.from(table);
        if (table !== 'token_vault') return query;
        const upsert = query.upsert.bind(query);
        query.upsert = ((...args: Parameters<typeof upsert>) => {
          writes += 1;
          if (writes !== write) return upsert(...args);
          return {
            then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
              meanwhile()
                .then(() => upsert(...args))
                .then(resolve, reject),
          };
        }) as typeof query.upsert;
        return query;
      },
    } as ReturnType<typeof db.client>;
  }

  async function reconnect() {
    // So the save's updated_at cannot fall in the same millisecond as the claim's.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await expect(
      savePinterestConnection(db.client(), {
        accountId: ACCOUNT,
        account: { id: 'other', username: 'other-login', accountType: 'BUSINESS' },
        board: { id: '999', name: 'Other board' },
        tokens: {
          accessToken: 'second-login-access',
          refreshToken: 'second-login-refresh',
          expiresAt: inDays(30),
          refreshTokenExpiresAt: inDays(60),
          scopes: [],
        },
      }),
    ).resolves.toEqual({ success: true });
  }

  const errorLines = () => vi.mocked(console.error).mock.calls.flat().join('\n');

  it('asks for a reconnect when the owner reconnects between the claim and the vault write', async () => {
    await seed();
    fetchMock.mockResolvedValueOnce(minted());
    const result = await getPinterestAccessToken(interruptedAt(1, reconnect), ACCOUNT, {
      client: CLIENT,
      forceRefresh: true,
    });
    expect(result).toEqual({ ok: false, reason: 'reconnect_needed' });
    // The old login's keys did land on top of the new login's.
    await expect(stored('refresh')).resolves.toBe('new-refresh');
    expect(row()).toMatchObject({ status: 'needs_action', display_name: 'other-login' });
    expect(errorLines()).toContain('changed while a refreshed token was being stored');
  });

  it('asks for a reconnect when a reconnect is followed by a half-failed vault write', async () => {
    await seed();
    fetchMock.mockResolvedValueOnce(minted());
    const client = interruptedAt(2, async () => {
      await reconnect();
      db.fail('token_vault', 'upsert');
    });
    const result = await getPinterestAccessToken(client, ACCOUNT, { client: CLIENT, forceRefresh: true });
    expect(result).toEqual({ ok: false, reason: 'reconnect_needed' });
    expect(row().status).toBe('needs_action');
    expect(errorLines()).toContain('changed while a refreshed token was being stored');
  });

  it.each([401, 500])('leaves the connection alone on HTTP %i', async (status) => {
    await seed();
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 2 }, status));
    await expect(get({ forceRefresh: true })).resolves.toEqual({ ok: false, reason: 'try_again' });
    expect(row().status).toBe('active');
  });

  it.each([
    ['no refresh token', { refresh: null }],
    ['an expired refresh token', { refreshDays: -1 }],
  ])('asks for a reconnect with %s, without calling Pinterest', async (_name, options) => {
    await seed({ accessDays: -1, ...options });
    await expect(get()).resolves.toEqual({ ok: false, reason: 'reconnect_needed' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row().status).toBe('needs_action');
  });

  it('answers not_connected, reconnect_needed and try_again', async () => {
    await expect(get()).resolves.toEqual({ ok: false, reason: 'not_connected' });
    await seed({ status: 'needs_action' });
    await expect(get()).resolves.toEqual({ ok: false, reason: 'reconnect_needed' });
    db.fail('social_connections', 'select');
    await expect(get()).resolves.toEqual({ ok: false, reason: 'try_again' });
  });
});

describe('refreshPinterestTokensDue', () => {
  it('renews only what is within 14 days, on either token', async () => {
    await seed({ accessDays: 20, refreshDays: 10 });
    await seed({ account: OTHER_ACCOUNT, id: OTHER_CONNECTION, accessDays: 20, refreshDays: 50 });
    fetchMock.mockResolvedValueOnce(minted());
    await expect(refreshPinterestTokensDue({ db: db.client(), client: CLIENT }, new Date())).resolves.toEqual({
      checked: 2,
      due: 1,
      refreshed: 1,
      reconnectNeeded: 0,
      failed: 0,
    });
    await expect(stored('refresh', OTHER_CONNECTION)).resolves.toBe('old-refresh');
  });

  it('keeps going when one brand fails', async () => {
    await seed({ accessDays: 5 });
    await seed({ account: OTHER_ACCOUNT, id: OTHER_CONNECTION, accessDays: 5 });
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 503)).mockResolvedValueOnce(minted());
    await expect(refreshPinterestTokensDue({ db: db.client(), client: CLIENT }, new Date())).resolves.toMatchObject({
      due: 2,
      refreshed: 1,
      failed: 1,
    });
  });

  it('throws when the connections cannot be listed', async () => {
    db.fail('social_connections', 'select');
    await expect(refreshPinterestTokensDue({ db: db.client(), client: CLIENT }, new Date())).rejects.toThrow(/lookup failed/);
  });
});
