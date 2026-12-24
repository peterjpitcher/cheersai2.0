import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

const mocks = vi.hoisted(() => ({ createServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/supabase/service', () => mocks);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: vi.fn(async () => ({ accountId: 'brand-1' })),
}));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: vi.fn(async () => ({ accountId: 'brand-1' })) }));

import { dismissOptimisationRecommendation } from '@/app/(app)/campaigns/actions';

const rows = () => [
  { id: 'a1', account_id: 'brand-1', campaign_id: 'c1', status: 'planned', recommendation_payload: { category: 'x' } },
  { id: 'a2', account_id: 'brand-2', campaign_id: 'c2', status: 'planned', recommendation_payload: {} },
];

describe('dismissing a recommendation', () => {
  let db: ReturnType<typeof filteringDb>;

  beforeEach(() => {
    db = filteringDb({ meta_optimisation_actions: rows() });
    mocks.createServiceSupabaseClient.mockReturnValue(db.client);
  });

  it('puts this brand’s waiting recommendation aside and records when', async () => {
    await expect(dismissOptimisationRecommendation('a1')).resolves.toEqual({ success: true });
    expect(db.tables.meta_optimisation_actions![0]).toMatchObject({
      status: 'skipped',
      recommendation_payload: { category: 'x', dismissedAt: expect.any(String) },
    });
  });

  it('leaves another brand’s alone', async () => {
    await expect(dismissOptimisationRecommendation('a2')).resolves.toHaveProperty('error');
    expect(db.tables.meta_optimisation_actions![1]).toMatchObject({ status: 'planned' });
  });

  it('says so when it cannot be saved', async () => {
    db.fail({ table: 'meta_optimisation_actions', operation: 'update' });

    await expect(dismissOptimisationRecommendation('a1')).resolves.toEqual({
      error: 'The recommendation was not dismissed. Please try again.',
    });
  });
});
