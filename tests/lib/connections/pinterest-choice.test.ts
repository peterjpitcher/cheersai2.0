import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  claimPinterestBoardChoice,
  createPinterestBoardChoice,
  findChosenPinterestBoard,
  readPinterestBoardChoice,
} from '@/lib/connections/pinterest-choice';

import { ACCOUNT, InMemoryPinterestDb, OTHER_ACCOUNT, USER } from '../platform-send/pinterest/test-db';

let db: InMemoryPinterestDb;

const input = {
  userId: USER,
  accountId: ACCOUNT,
  accessToken: 'choice-access',
  refreshToken: 'choice-refresh',
  expiresAt: '2027-01-20T10:00:00.000Z',
  refreshTokenExpiresAt: null,
  scopes: ['boards:read'],
  account: { id: '9', username: 'planandorganise', accountType: null },
  incomplete: false,
  currentBoardId: null,
  boards: [{ id: '123', name: 'Planning', privacy: 'PUBLIC' }],
};

beforeEach(() => {
  vi.stubEnv('TOKEN_VAULT_KEY', randomBytes(32).toString('hex'));
  db = new InMemoryPinterestDb();
  db.seed('accounts', [{ id: ACCOUNT }, { id: OTHER_ACCOUNT }]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const read = (token: string, userId = USER, owned = [ACCOUNT]) =>
  readPinterestBoardChoice(db.client(), { token, userId, ownedAccountIds: owned });

describe('pending board choice', () => {
  it('keeps the tokens encrypted and hands them back to the same person once', async () => {
    const token = await createPinterestBoardChoice(db.client(), input);
    expect(JSON.stringify(db.rows('oauth_states'))).not.toMatch(/choice-access|choice-refresh/);

    const result = await read(token);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findChosenPinterestBoard(result.choice, '123')).toMatchObject({ name: 'Planning' });
    expect(findChosenPinterestBoard(result.choice, '456')).toBeNull();

    await expect(claimPinterestBoardChoice(db.client(), result.choice)).resolves.toBe(true);
    await expect(claimPinterestBoardChoice(db.client(), result.choice)).resolves.toBe(false);
    await expect(read(token)).resolves.toEqual({ ok: false, reason: 'used' });
    expect(db.rows('oauth_states')[0].auth_code).toBeNull();
  });

  it('refuses another brand or another person', async () => {
    const token = await createPinterestBoardChoice(db.client(), input);
    await expect(read(token, USER, [OTHER_ACCOUNT])).resolves.toEqual({ ok: false, reason: 'not_found' });
    await expect(read(token, OTHER_ACCOUNT)).resolves.toEqual({ ok: false, reason: 'forbidden' });
  });

  it('expires after 10 minutes and drops the tokens', async () => {
    const token = await createPinterestBoardChoice(db.client(), input);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    await expect(read(token)).resolves.toEqual({ ok: false, reason: 'expired' });
    expect(db.rows('oauth_states')[0].auth_code).toBeNull();
  });
});
