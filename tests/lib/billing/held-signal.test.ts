import { describe, expect, it, vi } from 'vitest';

const set = vi.fn();
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ set })), headers: vi.fn() }));
vi.mock('@/lib/billing/enforcement', () => ({ isBillingEnforcementEnabled: async () => true }));

const { assertEntitled } = await import('@/lib/billing/entitlement-server');

const supabase = {
  from: () => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: { archived_at: null, billing_override: 'suspended' }, error: null }) }),
    }),
  }),
} as never;

describe('a held brand', () => {
  it('is told why, even when the caller only reports a failure', async () => {
    await expect(assertEntitled({ supabase, accountId: 'b1' }, 'publish')).rejects.toThrow('on hold');

    expect(set).toHaveBeenCalledWith('cheers_brand_held', 'suspended', expect.objectContaining({ maxAge: 60 }));
  });
});

describe('where no cookie can be set', () => {
  it('still refuses with the reason', async () => {
    const { cookies } = await import('next/headers');
    vi.mocked(cookies).mockRejectedValueOnce(new Error('outside a request scope'));

    await expect(assertEntitled({ supabase, accountId: 'b1' }, 'publish')).rejects.toThrow('on hold');
  });
});
