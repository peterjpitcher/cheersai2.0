import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LinkedInTokenError } from '@/lib/connections/linkedin-oauth';
import { getLinkedInAccessToken } from '@/lib/connections/linkedin-token';

const refresh = vi.hoisted(() => vi.fn());
const vault = vi.hoisted(() => ({ access: 'stored-access' as string | null, refresh: null as string | null, writes: [] as string[] }));

vi.mock('@/lib/connections/linkedin-oauth', async (original) => ({
  ...(await original<typeof import('@/lib/connections/linkedin-oauth')>()),
  isLinkedInConfigured: () => true,
  refreshLinkedInToken: refresh,
}));
vi.mock('@/lib/connections/linkedin-persist', () => ({
  readLinkedInVaultToken: async (_: unknown, __: string, type: 'access' | 'refresh') => vault[type],
  writeLinkedInVaultToken: async (_: unknown, __: string, type: string) => {
    vault.writes.push(type);
  },
}));

const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

function database(expiresAt: string) {
  const updates: Array<Record<string, unknown>> = [];
  const row = { id: 'connection-1', status: 'active', token_expires_at: expiresAt, updated_at: '2026-12-01T00:00:00Z' };
  const db = {
    from: () => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        update: (patch: Record<string, unknown>) => {
          updates.push(patch);
          return builder;
        },
        maybeSingle: async () => ({ data: row, error: null }),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: [{ id: row.id, updated_at: 'new' }], error: null }).then(resolve),
      };
      return builder;
    },
  };
  return { db: db as unknown as Parameters<typeof getLinkedInAccessToken>[0], updates };
}

beforeEach(() => {
  refresh.mockReset();
  vault.refresh = null;
  vault.writes = [];
});

describe('getLinkedInAccessToken', () => {
  it('uses the stored token while it has time left', async () => {
    const { db } = database(inDays(30));
    expect(await getLinkedInAccessToken(db, 'brand-1')).toMatchObject({ ok: true, accessToken: 'stored-access', refreshed: false });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('asks for a reconnect when it has run out and there is no refresh token', async () => {
    const { db, updates } = database(inDays(-1));
    expect(await getLinkedInAccessToken(db, 'brand-1')).toEqual({ ok: false, reason: 'reconnect_needed' });
    expect(updates).toContainEqual({ status: 'needs_action' });
  });

  it('refreshes and stores the new token, also when forced', async () => {
    vault.refresh = 'refresh';
    refresh.mockResolvedValue({ accessToken: 'new-access', refreshToken: null, expiresAt: inDays(60) });
    const { db } = database(inDays(30));

    expect(await getLinkedInAccessToken(db, 'brand-1', { forceRefresh: true })).toMatchObject({
      ok: true,
      accessToken: 'new-access',
      refreshed: true,
    });
    expect(vault.writes).toEqual(['access']);
  });

  it('asks for a reconnect when LinkedIn refuses the refresh, and only retries an outage', async () => {
    vault.refresh = 'refresh';
    refresh.mockRejectedValueOnce(new LinkedInTokenError('refused', 400, 'invalid_grant'));
    expect(await getLinkedInAccessToken(database(inDays(-1)).db, 'brand-1')).toEqual({ ok: false, reason: 'reconnect_needed' });

    refresh.mockRejectedValueOnce(new LinkedInTokenError('unavailable', 503, null));
    const outage = database(inDays(-1));
    expect(await getLinkedInAccessToken(outage.db, 'brand-1')).toEqual({ ok: false, reason: 'try_again' });
    expect(outage.updates).toEqual([]);
  });
});
