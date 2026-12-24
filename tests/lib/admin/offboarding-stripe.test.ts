import { describe, expect, it, vi } from 'vitest';

const live = vi.fn();
vi.mock('@/lib/billing/reconcile', () => ({ hasLiveCheersSubscription: (...args: unknown[]) => live(...args) }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }));

const { offboardBrand } = await import('@/lib/admin/offboarding');

const writes: string[] = [];
const service = {
  from: (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const name of ['select', 'eq', 'in']) chain[name] = () => chain;
    chain.update = () => (writes.push(table), chain);
    chain.maybeSingle = async () => ({ data: { id: 'b1', offboarded_at: null }, error: null });
    return chain;
  },
};

describe('offboarding asks Stripe, not only our rows', () => {
  it('refuses a brand Stripe is still billing though no row says so', async () => {
    live.mockResolvedValue(true);

    await expect(offboardBrand(service as never, 'b1')).resolves.toEqual({
      error: "Cancel the brand's Stripe subscription first, then offboard.",
    });
    expect(writes).toEqual([]);
  });

  it('changes nothing when Stripe cannot be checked', async () => {
    live.mockRejectedValue(new Error('Stripe down'));

    await expect(offboardBrand(service as never, 'b1')).rejects.toThrow('Stripe down');
    expect(writes).toEqual([]);
  });
});
