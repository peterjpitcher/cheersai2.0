import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { storedTokenOpens } from '@/lib/connections/ads-account-access';
import { encrypt } from '@/lib/token-vault';
import { filteringDb } from '../../../tests/helpers/filtering-db';

vi.mock('@/lib/meta/graph', () => ({ getMetaGraphApiBase: () => 'https://graph.test' }));

const fetchMock = vi.fn<(url: string) => Promise<Response>>();
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function stored() {
  const sealed = encrypt('old-token');
  return {
    account_id: 'a1',
    token_type: 'access',
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    tag: sealed.tag,
    key_version: sealed.keyVersion,
  };
}
const opens = (rows: Array<Record<string, unknown>>) =>
  storedTokenOpens(filteringDb({ meta_ad_account_tokens: rows }).client as never, 'a1', 'act_1');

beforeEach(() => {
  vi.stubEnv('TOKEN_VAULT_KEY', randomBytes(32).toString('hex'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fetchMock.mockReset().mockResolvedValue(answer({ id: 'act_1' }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('storedTokenOpens', () => {
  it('is yes when the saved sign-in reads the account', async () => {
    await expect(opens([stored()])).resolves.toBe('yes');
    expect(fetchMock.mock.calls[0]![0]).toContain('/act_1?');
  });

  it('is no without a saved token, or when Meta refuses it', async () => {
    await expect(opens([])).resolves.toBe('no');
    fetchMock.mockResolvedValue(answer({ error: { code: 190 } }, 400));
    await expect(opens([stored()])).resolves.toBe('no');
  });

  it.each([
    ['is busy', () => Promise.resolve(answer({ error: { code: 17 } }, 400))],
    ['is down', () => Promise.resolve(answer({}, 503))],
    ['cannot be reached', () => Promise.reject(new Error('offline'))],
  ])('is unknown when Meta %s', async (_label, reply) => {
    fetchMock.mockImplementation(reply);
    await expect(opens([stored()])).resolves.toBe('unknown');
  });
});
