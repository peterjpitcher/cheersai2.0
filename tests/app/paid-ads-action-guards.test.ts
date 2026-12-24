import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ role: 'owner' as 'owner' | 'member', from: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    accountId: 'brand-1',
    role: state.role,
    features: { paidAds: true },
    user: { id: 'user-1' },
    supabase: {},
  }),
}));
vi.mock('@/lib/billing/entitlement-server', () => {
  class EntitlementError extends Error {}
  return {
    EntitlementError,
    assertEntitled: vi.fn(async () => {
      throw new EntitlementError('This brand is on hold.');
    }),
  };
});
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => ({ from: state.from }) }));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { ...actual, featureFlags: { ...actual.featureFlags, foodBooking: true } };
});
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import * as actions from '@/app/(app)/campaigns/actions';

beforeEach(() => {
  state.role = 'owner';
  state.from.mockClear();
});

describe('paid ads on billing hold', () => {
  it.each([
    ['generate', () => actions.generateCampaignAction({} as never)],
    ['save a draft', () => actions.saveCampaignDraft({} as never, {} as never)],
    ['create a food campaign', () => actions.createFoodBookingCampaign({} as never)],
    ['apply a recommendation', () => actions.applyOptimisationRecommendation('a1')],
    ['switch on a replacement ad', () => actions.activateOptimisationReplacementAd('a1')],
  ])('refuses to %s', async (_name, call) => {
    expect(await call()).toEqual({ error: 'This brand is on hold.' });
    expect(state.from).not.toHaveBeenCalled();
  });
});

describe('paid ads for a member', () => {
  it.each([
    ['delete a campaign', () => actions.deleteCampaign('c1')],
    ['switch on a replacement ad', () => actions.activateOptimisationReplacementAd('a1')],
  ])('refuses to %s', async (_name, call) => {
    state.role = 'member';

    expect(await call()).toEqual({ error: expect.stringContaining('owner') });
    expect(state.from).not.toHaveBeenCalled();
  });
});
