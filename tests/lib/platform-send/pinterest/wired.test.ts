import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readPinterestVaultToken, writePinterestVaultToken } from '@/lib/connections/pinterest-persist';
import { getPinterestAccessToken } from '@/lib/connections/pinterest-token';
import { PINTEREST_SANDBOX_API_BASE_URL } from '@/lib/platform-send/pinterest/api';
import { createWiredPinterestSender } from '@/lib/platform-send/pinterest/wired';
import type { SendInput } from '@/lib/platform-send/senders';

import { ACCOUNT, CONNECTION, InMemoryPinterestDb, OTHER_ACCOUNT, jsonResponse } from './test-db';

const fetchMock = vi.fn();
let db: InMemoryPinterestDb;

beforeEach(async () => {
  vi.stubEnv('TOKEN_VAULT_KEY', randomBytes(32).toString('hex'));
  db = new InMemoryPinterestDb();
  db.seed('accounts', [{ id: ACCOUNT }, { id: OTHER_ACCOUNT }]);
  db.seed('social_connections', [
    {
      id: CONNECTION,
      account_id: ACCOUNT,
      provider: 'pinterest',
      status: 'active',
      token_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      metadata: { defaultBoardId: '555' },
    },
  ]);
  await writePinterestVaultToken(db.client(), CONNECTION, 'access', 'old-access');
  await writePinterestVaultToken(db.client(), CONNECTION, 'refresh', 'old-refresh');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const input = (accountId = ACCOUNT): SendInput => ({
  refreshAccessToken: async () => {
    const token = await getPinterestAccessToken(db.client(), accountId, {
      client: { clientId: 'app-id', clientSecret: 'app-secret', apiBaseUrl: PINTEREST_SANDBOX_API_BASE_URL },
      forceRefresh: true,
    });
    if (!token.ok) throw new Error('not renewed');
    return token.accessToken;
  },
  accountId,
  connectionId: CONNECTION,
  accessToken: 'old-access',
  platformAccountId: 'planner',
  body: 'A weekly planner.',
  mediaUrls: ['https://storage.example/a.jpg'],
  options: { pinLink: 'https://planandorganise.co.uk/x' },
  signal: new AbortController().signal,
});

const sender = () => createWiredPinterestSender({ db: db.client(), apiBaseUrl: PINTEREST_SANDBOX_API_BASE_URL });

describe('createWiredPinterestSender', () => {
  it('uses the stored default board and, after a 401, rotates the tokens on the same host', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ code: 2 }, 401))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 2592000 }))
      .mockResolvedValueOnce(jsonResponse({ id: '987' }, 201));

    await expect(sender().send(input())).resolves.toMatchObject({ status: 'sent', postId: '987' });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      `${PINTEREST_SANDBOX_API_BASE_URL}/pins`,
      `${PINTEREST_SANDBOX_API_BASE_URL}/oauth/token`,
      `${PINTEREST_SANDBOX_API_BASE_URL}/pins`,
    ]);
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer new-access');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({ board_id: '555' });
    await expect(readPinterestVaultToken(db.client(), CONNECTION, 'refresh')).resolves.toBe('new-refresh');
  });

  it("never uses another brand's default board", async () => {
    await expect(sender().send(input(OTHER_ACCOUNT))).resolves.toMatchObject({ status: 'failed', code: 'board_missing' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
