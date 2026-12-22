import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PinterestTokenError,
  buildPinterestOAuthUrl,
  exchangePinterestCode,
  refreshPinterestAccessToken,
} from '@/lib/connections/pinterest-oauth';
import { PINTEREST_SANDBOX_API_BASE_URL } from '@/lib/platform-send/pinterest/api';

import { jsonResponse } from '../platform-send/pinterest/test-db';

const CLIENT = { clientId: 'app-id', clientSecret: 'app-secret' };
const SITE = 'https://cheers.orangejelly.co.uk/';
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('buildPinterestOAuthUrl', () => {
  it('asks for exactly the pin scopes and the account name', () => {
    const url = new URL(buildPinterestOAuthUrl({ clientId: 'app-id', siteUrl: SITE, state: 'abc' }));
    expect(url.origin + url.pathname).toBe('https://www.pinterest.com/oauth/');
    expect(url.searchParams.get('redirect_uri')).toBe('https://cheers.orangejelly.co.uk/api/oauth/pinterest/callback');
    expect(url.searchParams.get('scope')).toBe('boards:read,boards:write,pins:read,pins:write,user_accounts:read');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('state')).toBe('abc');
  });
});

describe('token calls', () => {
  it('exchanges a code with Basic auth', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        access_token: 'pina-1',
        refresh_token: 'pinr-1',
        expires_in: 2592000,
        refresh_token_expires_in: 5184000,
        scope: 'boards:read pins:write',
      }),
    );
    const before = Date.now();
    const tokens = await exchangePinterestCode('the-code', { ...CLIENT, siteUrl: SITE });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.pinterest.com/v5/oauth/token');
    expect(init.headers.Authorization).toBe(`Basic ${Buffer.from('app-id:app-secret').toString('base64')}`);
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'https://cheers.orangejelly.co.uk/api/oauth/pinterest/callback',
      continuous_refresh: 'true',
    });
    expect(tokens).toMatchObject({ accessToken: 'pina-1', refreshToken: 'pinr-1', scopes: ['boards:read', 'pins:write'] });
    expect(Date.parse(tokens.expiresAt) - before).toBeGreaterThanOrEqual(2592000 * 1000);
    expect(Date.parse(tokens.refreshTokenExpiresAt as string) - before).toBeGreaterThanOrEqual(5184000 * 1000);
  });

  it('refreshes on the sandbox host and reads the absolute expiry', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ access_token: 'pina-2', refresh_token: 'pinr-2', expires_in: 100, refresh_token_expires_at: 1900000000 }),
    );
    const tokens = await refreshPinterestAccessToken('pinr-1', { ...CLIENT, apiBaseUrl: PINTEREST_SANDBOX_API_BASE_URL });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api-sandbox.pinterest.com/v5/oauth/token');
    expect(tokens.refreshTokenExpiresAt).toBe(new Date(1900000000 * 1000).toISOString());
  });

  it.each([
    [400, 'invalid_grant'],
    [401, 'rejected'],
    [429, 'unavailable'],
    [503, 'unavailable'],
  ])('maps HTTP %i to %s without repeating any secret', async (status, kind) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 2, message: 'pinr-1 app-secret' }, status));
    const error = await refreshPinterestAccessToken('pinr-1', CLIENT).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PinterestTokenError);
    expect(error).toMatchObject({ kind, status, code: 2 });
    expect((error as Error).message).not.toMatch(/pinr-1|app-secret/);
  });

  it('treats a network failure as unavailable', async () => {
    fetchMock.mockRejectedValueOnce(new Error('socket pinr-1'));
    await expect(refreshPinterestAccessToken('pinr-1', CLIENT)).rejects.toMatchObject({ kind: 'unavailable', status: null });
  });
});
