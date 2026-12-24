import { beforeEach, describe, expect, it, vi } from 'vitest';

const reconcile = vi.fn();
vi.mock('@/lib/billing/reconcile', () => ({ reconcileBrandFromStripe: (...args: unknown[]) => reconcile(...args) }));
const missing = vi.fn((): string[] => []);
vi.mock('@/lib/billing/stripe', () => ({ missingBillingEnv: () => missing() }));
const rows = vi.fn();
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({ from: () => ({ select: () => ({ order: () => ({ range: () => rows() }) }) }) }),
}));
vi.mock('@/lib/logging', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) }));

const { GET } = await import('@/app/api/cron/reconcile-billing/route');

const call = (secret = 'cron-secret') => GET(new Request('https://x/api/cron/reconcile-billing', { headers: { authorization: `Bearer ${secret}` } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CRON_SECRET', 'cron-secret');
  missing.mockReturnValue([]);
  rows.mockResolvedValue({ data: [{ account_id: 'a' }, { account_id: 'b' }], error: null });
  reconcile.mockResolvedValue({});
});

describe('daily billing reconcile', () => {
  it('reads every brand with a Stripe customer, without writing to Stripe', async () => {
    const response = await call();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ checked: 2, failed: 0, notReached: 0 });
    expect(reconcile.mock.calls.map(([id, deps]) => [id, deps.readStripeOnly]).sort()).toEqual([['a', true], ['b', true]]);
  });

  it('carries on past a brand that fails, and reports the run as failed', async () => {
    reconcile.mockRejectedValueOnce(new Error('Stripe down'));

    const response = await call();

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ checked: 2, failed: 1 });
  });

  it('fails, rather than reporting nothing to do, when the brands cannot be listed', async () => {
    rows.mockResolvedValue({ data: null, error: { message: 'db down' } });

    expect((await call()).status).toBe(500);
  });

  it('refuses a wrong secret and says when Stripe is not set up', async () => {
    expect((await call('wrong')).status).toBe(401);
    missing.mockReturnValue(['STRIPE_SECRET_KEY']);
    expect((await call()).status).toBe(503);
    expect(reconcile).not.toHaveBeenCalled();
  });
});

describe('the time budget', () => {
  it('starts no further brand after 220 seconds', async () => {
    let clock = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    reconcile.mockImplementation(async () => {
      clock += 225_000;
    });

    const response = await call();

    await expect(response.json()).resolves.toMatchObject({ checked: 1, notReached: 1 });
    now.mockRestore();
  });
});
