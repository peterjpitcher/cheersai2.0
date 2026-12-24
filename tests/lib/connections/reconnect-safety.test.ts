/**
 * A reconnect that fails leaves the working connection exactly as it was, and
 * one Facebook sign-in also refreshes Instagram on the same Page.
 */

import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshInstagramFromFacebook } from '@/lib/connections/instagram-follow';
import { loadBrandConnections, saveProviderConnection } from '@/lib/connections/persist';
import { decrypt } from '@/lib/token-vault';
import { InMemoryConnectionsDb } from '../../helpers/in-memory-connections-db';

let db: InMemoryConnectionsDb;
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => db.client() }));
const readExpiry = vi.fn<(token: string) => Promise<string | null>>(async () => null);
vi.mock('@/lib/connections/token-exchange', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/connections/token-exchange')>()),
  readPageTokenExpiry: (token: string) => readExpiry(token),
}));

const ACCOUNT = '11111111-1111-4111-8111-111111111111';

const exchange = (token: string, pageId = '1') => ({
  accessToken: token,
  displayName: `Page ${pageId}`,
  metadata: { pageId },
  expiresAt: null,
});
const save = (token: string, pageId?: string) =>
  saveProviderConnection(db.client(), { accountId: ACCOUNT, provider: 'facebook', exchange: exchange(token, pageId), scopes: [] });

const row = (provider = 'facebook') => db.rows('social_connections').find((entry) => entry.provider === provider)!;
const storedToken = (provider = 'facebook') => {
  const vault = db.rows('token_vault').find((entry) => entry.social_connection_id === row(provider).id)!;
  return decrypt({ ciphertext: vault.ciphertext as string, iv: vault.iv as string, tag: vault.tag as string, keyVersion: 1 });
};

beforeEach(async () => {
  vi.stubEnv('TOKEN_VAULT_KEY', randomBytes(32).toString('hex'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  readExpiry.mockReset().mockResolvedValue(null);
  db = new InMemoryConnectionsDb();
  db.seed('accounts', [{ id: ACCOUNT }]);
  expect((await save('old-token')).success).toBe(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('reconnecting', () => {
  it.each([
    ['the token cannot be stored', 'token_vault', 'upsert'],
    ['the connection cannot be updated', 'social_connections', 'update'],
    ['the stored tokens cannot be read first', 'token_vault', 'select'],
  ] as const)('keeps the working connection when %s', async (_label, table, op) => {
    const before = row();
    db.fail(table, op, 1);

    const result = await save('new-token', '2');

    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
    expect(row()).toEqual(before);
    expect(row().status).toBe('active');
    expect(storedToken()).toBe('old-token');
  });

  it('keeps the working connection when Meta says the new token is not valid', async () => {
    readExpiry.mockRejectedValue(new Error('not valid'));
    const before = row();

    expect((await save('new-token', '2')).success).toBe(false);
    expect(row()).toEqual(before);
    expect(storedToken()).toBe('old-token');
  });

  it('leaves a disconnected connection with no token', async () => {
    db.tables.token_vault!.length = 0;
    db.tables.social_connections![0]!.status = 'needs_action';
    db.fail('social_connections', 'update', 1);

    expect((await save('new-token')).success).toBe(false);
    expect(db.rows('token_vault')).toEqual([]);
  });

  it('tries once more to put the old token back', async () => {
    db.fail('social_connections', 'update', 1);
    db.fail('token_vault', 'upsert', 1, { skip: 1 });

    expect((await save('new-token', '2')).success).toBe(false);
    expect(storedToken()).toBe('old-token');
    expect(row().status).toBe('active');
  });

  it.each([
    ['the same Page', '1', 'active'],
    ['another Page', '2', 'needs_action'],
  ])('when the old token cannot be put back, a reconnect to %s leaves it %s', async (_label, pageId, status) => {
    db.fail('social_connections', 'update', 1);
    db.fail('token_vault', 'upsert', 2, { skip: 1 });

    expect((await save('new-token', pageId)).success).toBe(false);
    expect(row().status).toBe(status);
  });

  it('keeps no token in the older plain column', async () => {
    db.tables.social_connections![0]!.access_token = 'plain-old';

    expect((await save('new-token')).success).toBe(true);
    expect(row().access_token).toBeNull();
  });

  it('stores the new one, clearing the older expiry column', async () => {
    db.tables.social_connections![0]!.expires_at = '2020-01-01T00:00:00.000Z';

    expect((await save('new-token', '2')).success).toBe(true);

    expect(row()).toMatchObject({ status: 'active', expires_at: null, token_expires_at: null, metadata: { pageId: '2' } });
    expect(storedToken()).toBe('new-token');
  });
});

describe('one Meta sign-in', () => {
  const page = { id: '1', name: 'Page 1', accessToken: 'fresh-token', tasks: ['CREATE_CONTENT'], instagram: { id: 'ig-1', username: 'pub', name: null } };
  const scopes = ['instagram_basic', 'instagram_content_publish'];

  async function follow(grantedScopes: string[], pageId = '1', storedInstagram = 'ig-1') {
    await saveProviderConnection(db.client(), {
      accountId: ACCOUNT,
      provider: 'instagram',
      exchange: { ...exchange('old-instagram', pageId), metadata: { pageId, igBusinessId: storedInstagram } },
      scopes: [],
    });
    const connections = await loadBrandConnections(db.client(), ACCOUNT);
    return refreshInstagramFromFacebook(db.client(), { accountId: ACCOUNT, page, grantedScopes, metaUserId: null, connections });
  }

  const probe = vi.fn<(url: string) => Promise<Response>>();
  beforeEach(() => {
    probe.mockReset().mockResolvedValue(new Response(JSON.stringify({ data: [] })));
    vi.stubGlobal('fetch', probe);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refreshes Instagram on the same Page, once the new token has read its posting limit', async () => {
    expect(await follow(scopes)).toBe('refreshed');
    expect(storedToken('instagram')).toBe('fresh-token');
    expect(probe.mock.calls[0]![0]).toContain('/ig-1/content_publishing_limit?');
    expect(probe.mock.calls[0]![0]).toContain('access_token=fresh-token');
  });

  it('says nothing about an Instagram on another Page', async () => {
    expect(await follow(scopes, '9')).toBe('skipped');
    expect(storedToken('instagram')).toBe('old-instagram');
  });

  it('keeps the working token when posting to Instagram was not allowed', async () => {
    expect(await follow([])).toBe('failed');
    expect(storedToken('instagram')).toBe('old-instagram');
  });

  it('keeps the working token when the Page now has another Instagram account', async () => {
    expect(await follow(scopes, '1', 'ig-other')).toBe('failed');
    expect(storedToken('instagram')).toBe('old-instagram');
    expect(row('instagram').metadata).toMatchObject({ igBusinessId: 'ig-other' });
  });

  it.each([
    ['refuses the read', async () => new Response(JSON.stringify({ error: { code: 10 } }), { status: 400 })],
    ['cannot be reached', async () => Promise.reject(new Error('offline'))],
  ])('keeps the working token when Meta %s', async (_label, answer) => {
    probe.mockImplementation(answer);
    expect(await follow(scopes)).toBe('failed');
    expect(storedToken('instagram')).toBe('old-instagram');
  });
});
