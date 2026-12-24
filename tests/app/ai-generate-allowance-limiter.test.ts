import { afterEach, describe, expect, it, vi } from 'vitest';

/** The writing allowance through the real limiter, with only the database call faked. */

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => ({ rpc }) }));

afterEach(() => vi.unstubAllEnvs());

describe('the daily writing allowance', () => {
  it('counts 300 a day for each brand under its own key', async () => {
    vi.stubEnv('TOKEN_VAULT_KEY', 'a'.repeat(64));
    rpc.mockResolvedValue({ data: [{ allowed: true, hits: 1, resets_at: '2027-01-01T00:00:00Z' }], error: null });
    const { consumeAuthRateLimit } = await import('@/lib/auth/rate-limit');

    await consumeAuthRateLimit('ai_post_generation', { email: '', ip: '', accountId: 'brand-a' });
    await consumeAuthRateLimit('ai_post_generation', { email: '', ip: '', accountId: 'brand-b' });

    const [first, second] = rpc.mock.calls.map(([, args]) => args as { p_key: string; p_limit: number; p_window_seconds: number });
    expect(rpc.mock.calls[0]?.[0]).toBe('consume_rate_limit');
    expect(first).toMatchObject({ p_limit: 300, p_window_seconds: 86400 });
    expect(first!.p_key).toMatch(/^ai_post_generation:account:/);
    expect(first!.p_key.length).toBeLessThanOrEqual(200);
    expect(second!.p_key).not.toBe(first!.p_key);
  });
});
