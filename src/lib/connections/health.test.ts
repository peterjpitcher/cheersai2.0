import { describe, it, expect, vi } from 'vitest';

import { deriveConnectionHealth, getConnectionHealthSummaries } from './health';

const requireAuthContext = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: () => requireAuthContext() }));

// ---------------------------------------------------------------------------
// deriveConnectionHealth: pure function, no mocks needed
// ---------------------------------------------------------------------------

describe('deriveConnectionHealth', () => {
  it('should return green when status is active and token_expires_at is more than 7 days away', () => {
    const future30Days = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    expect(deriveConnectionHealth('active', future30Days, 'instagram')).toBe('green');
  });

  it('should return amber when status is active and token_expires_at is within 7 days', () => {
    const future3Days = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    expect(deriveConnectionHealth('active', future3Days, 'instagram')).toBe('amber');
  });

  it('should return red when token_expires_at is in the past', () => {
    const pastDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();
    expect(deriveConnectionHealth('active', pastDate, 'instagram')).toBe('red');
  });

  it('should return red for the legacy disconnected status', () => {
    // The live CHECK allows only active, expiring and needs_action; legacy values still map to red
    expect(deriveConnectionHealth('disconnected', null, 'facebook')).toBe('red');
  });

  it('should return red when status is expired', () => {
    expect(deriveConnectionHealth('expired', null, 'instagram')).toBe('red');
  });

  it('should return red when status needs action', () => {
    expect(deriveConnectionHealth('needs_action', null, 'facebook')).toBe('red');
  });

  it('should return green for Facebook page tokens where token_expires_at is null and status is active (page tokens do not expire)', () => {
    expect(deriveConnectionHealth('active', null, 'facebook')).toBe('green');
  });

  it('should return green for Instagram Page tokens where token_expires_at is null and status is active', () => {
    expect(deriveConnectionHealth('active', null, 'instagram')).toBe('green');
  });

  it('should return amber at exactly 7 days boundary', () => {
    const exactly7Days = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    // At exactly 7 days, the difference equals EXPIRY_WARNING_MS, so <= means amber
    expect(deriveConnectionHealth('active', exactly7Days, 'instagram')).toBe('amber');
  });

  it('should return green just past 7 days', () => {
    const justPast7Days = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000 + 60000).toISOString();
    expect(deriveConnectionHealth('active', justPast7Days, 'instagram')).toBe('green');
  });

  describe('Google (gbp): the hourly access token is renewed from the refresh token', () => {
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const inTenMinutes = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    it('is green with an expired access token and a stored refresh token', () => {
      expect(deriveConnectionHealth('active', anHourAgo, 'gbp', { hasRefreshToken: true })).toBe('green');
    });

    it('is green, not amber, while the access token is inside the 7 day warning window', () => {
      expect(deriveConnectionHealth('active', inTenMinutes, 'gbp', { hasRefreshToken: true })).toBe('green');
      expect(deriveConnectionHealth('active', null, 'gbp', { hasRefreshToken: true })).toBe('green');
    });

    it('is red without a refresh token, and red when it needs action', () => {
      expect(deriveConnectionHealth('active', inTenMinutes, 'gbp')).toBe('red');
      expect(deriveConnectionHealth('active', inTenMinutes, 'gbp', { hasRefreshToken: false })).toBe('red');
      expect(deriveConnectionHealth('needs_action', inTenMinutes, 'gbp', { hasRefreshToken: true })).toBe('red');
    });

    it('leaves Facebook and Instagram exactly as they were when the option is passed', () => {
      expect(deriveConnectionHealth('active', anHourAgo, 'facebook', { hasRefreshToken: true })).toBe('red');
      expect(deriveConnectionHealth('active', inTenMinutes, 'instagram', { hasRefreshToken: true })).toBe('amber');
    });
  });
});

describe('getConnectionHealthSummaries', () => {
  const row = (id: string, provider: string, extra: Record<string, unknown> = {}) => ({
    id,
    provider,
    platform_account_name: 'The Anchor',
    status: 'active',
    token_expires_at: null,
    expires_at: null,
    last_synced_at: null,
    access_token: null,
    metadata: { pageId: '1', igBusinessId: '2' },
    ...extra,
  });

  async function summaries(rows: unknown[], vault: unknown[]) {
    const builder = (result: unknown) => {
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'order']) chain[method] = () => chain;
      chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: result, error: null }).then(resolve);
      return chain;
    };
    requireAuthContext.mockResolvedValue({
      accountId: 'a1',
      features: { linkedin: true, pinterest: true },
      supabase: { from: (table: string) => builder(table === 'token_vault' ? vault : rows) },
    });
    return (await getConnectionHealthSummaries()).map((summary) => [summary.provider, summary.health]);
  }

  it('shows nothing for a connection disconnected on purpose', async () => {
    expect(await summaries([row('f', 'facebook', { status: 'needs_action' })], [])).toEqual([]);
  });

  it('shows red for Pinterest once its refresh token has run out, as its card does', async () => {
    const rows = [row('p', 'pinterest', { metadata: { refreshTokenExpiresAt: '2020-01-01T00:00:00.000Z' } })];
    const vault = ['access', 'refresh'].map((token_type) => ({ social_connection_id: 'p', token_type }));
    expect(await summaries(rows, vault)).toEqual([['pinterest', 'red']]);
  });
});
