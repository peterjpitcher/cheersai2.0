import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/api/cron/notify-expiring-connections/route';

/** The Pinterest warning follows the same rule as LinkedIn's: the refresh token's own expiry counts. */

const state = vi.hoisted(() => ({
  connections: [] as Array<Record<string, unknown>>,
  refreshStored: true,
  switchedOn: true,
  asked: [] as string[],
}));
const notify = vi.hoisted(() => vi.fn(async () => ({ status: 'inserted' })));

vi.mock('@/lib/security/cron-auth', () => ({ verifyCronAuth: () => ({ authorised: true }) }));
vi.mock('@/lib/notifications/insert', () => ({ insertNotification: notify }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => ({
    from: (table: string) => {
      let columns = '';
      const rows = (): unknown[] => {
        state.asked.push(`${table}:${columns}`);
        if (table === 'social_connections') return state.connections;
        if (table === 'meta_ad_accounts') return [];
        if (table === 'token_vault') return state.refreshStored ? [{ social_connection_id: 'c1' }] : [];
        if (table === 'accounts') return state.switchedOn ? [{ id: 'a1' }] : [];
        return [];
      };
      const builder = {
        select: (next: string) => {
          columns = next;
          return builder;
        },
        eq: () => builder,
        neq: () => builder,
        or: () => builder,
        gt: () => builder,
        lt: () => builder,
        in: () => builder,
        returns: () => builder,
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve),
      };
      return builder;
    },
  }),
}));

const NOW = new Date('2026-12-22T12:00:00.000Z');
const inDays = (days: number): string => new Date(NOW.getTime() + days * 86_400_000).toISOString();

const pin = (accessDays: number, refreshDays: number | null) => ({
  id: 'c1',
  account_id: 'a1',
  provider: 'pinterest',
  token_expires_at: inDays(accessDays),
  expires_at: null,
  metadata: refreshDays === null ? {} : { refreshTokenExpiresAt: inDays(refreshDays) },
});

async function run(): Promise<string[]> {
  await GET(new Request('https://example.test/api/cron/notify-expiring-connections'));
  return (notify.mock.calls as unknown as Array<[{ title: string }]>).map(([call]) => call.title);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  state.refreshStored = true;
  state.switchedOn = true;
  state.asked = [];
});
afterEach(() => vi.useRealTimers());

describe('Pinterest expiry warnings', () => {
  it('warns when the refresh token runs out within 7 days, though the access token does not', async () => {
    state.connections = [pin(40, 5)];
    expect(await run()).toEqual(['Pinterest: reconnect within 5 days']);
  });

  it.each([
    ['both are far off', 40, 200],
    ['the access token can be renewed', 3, 200],
    ['nothing is stored about the refresh token', 3, null],
  ])('stays quiet when %s', async (_label, access, refresh) => {
    state.connections = [pin(access, refresh)];
    expect(await run()).toEqual([]);
  });

  it('warns on the access token when the refresh token has already run out', async () => {
    state.connections = [pin(3, -1)];
    expect(await run()).toEqual(['Pinterest: reconnect within 3 days']);
  });

  it('stays quiet for a brand with Pinterest switched off', async () => {
    state.switchedOn = false;
    state.connections = [pin(40, 5)];
    expect(await run()).toEqual([]);
  });

  it('asks nothing extra when there is no Pinterest connection', async () => {
    state.connections = [{ ...pin(3, null), provider: 'facebook' }];
    expect(await run()).toEqual(['Facebook Page: reconnect within 3 days']);
    // The connections and the Meta Ads expiry dates, and nothing else.
    expect(state.asked).toHaveLength(2);
  });
});
