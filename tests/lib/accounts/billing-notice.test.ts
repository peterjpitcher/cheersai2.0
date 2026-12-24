import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.fn();
const enforced = vi.fn(async () => true);
vi.mock('@/lib/billing/enforcement', () => ({ isBillingEnforcementEnabled: () => enforced() }));
vi.mock('@/lib/billing/entitlement-server', () => ({ getBrandEntitlement: () => state() }));

const { getBillingNotice } = await import('@/lib/billing/notice');

const service = {
  from: () => ({
    select: () => ({
      eq: () => ({
        order: () => ({
          limit: () => ({
            maybeSingle: async () => ({ data: { current_period_start: '2026-12-20T12:00:00Z', current_period_end: null }, error: null }),
          }),
        }),
      }),
    }),
  }),
} as never;

beforeEach(() => enforced.mockResolvedValue(true));

describe('the billing notice on every screen', () => {
  it('warns a brand in grace, with the day it stops and the way to Billing', async () => {
    state.mockReturnValue('past_due_grace');

    await expect(getBillingNotice(service, 'b1', true)).resolves.toEqual({
      message: 'The last payment did not go through. Update the payment details by Sunday 27 December to keep posting.',
      billingLink: true,
    });
  });

  it('gives an owner of a lapsed brand a link, and a member none', async () => {
    state.mockReturnValue('lapsed');

    await expect(getBillingNotice(service, 'b1', true)).resolves.toMatchObject({ billingLink: true });
    await expect(getBillingNotice(service, 'b1', false)).resolves.toMatchObject({ billingLink: false });
  });

  it('says nothing for a paying brand or with enforcement off', async () => {
    state.mockReturnValue('active');
    await expect(getBillingNotice(service, 'b1', true)).resolves.toBeNull();
    enforced.mockResolvedValue(false);
    state.mockReturnValue('lapsed');
    await expect(getBillingNotice(service, 'b1', true)).resolves.toBeNull();
  });
});
