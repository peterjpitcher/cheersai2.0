import { describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@/lib/auth/features', () => ({
  requireFeatureContext: async () => ({ accountId: 'brand-1', supabase: db }),
}));
vi.mock('@/lib/billing/entitlement-server', () => ({
  assertEntitled: vi.fn(async () => {
    // The name is how the action knows this message is meant for the owner.
    throw Object.assign(new Error('This brand is on hold.'), { name: 'EntitlementError' });
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import * as actions from '@/app/actions/tournament';
import { assertEntitled } from '@/lib/billing/entitlement-server';

const fixture = { matchNumber: 1, round: 'group_stage', teamA: 'A', teamB: 'B', teamsConfirmed: true, showing: true, kickOffAt: '2027-06-01T19:00:00.000Z' };
const tournament = { name: 'Cup', slug: 'cup', postTemplate: 'x', platforms: ['facebook'], postLeadHours: 24 };

describe('tournaments for a brand on billing hold', () => {
  it.each([
    ['createTournament', 'create', () => actions.createTournament(tournament)],
    ['updateTournament', 'create', () => actions.updateTournament('t1', {})],
    ['createFixture', 'create', () => actions.createFixture('t1', fixture)],
    ['updateFixture', 'create', () => actions.updateFixture('t1', 'f1', fixture)],
    ['saveAndGenerateFixture', 'create', () => actions.saveAndGenerateFixture('t1', 'f1', fixture)],
    ['bulkGenerateAction', 'create', () => actions.bulkGenerateAction('t1')],
    ['publishNowFixture', 'publish', () => actions.publishNowFixture('t1', 'f1')],
    ['importFixtures', 'create', () => actions.importFixtures('t1', [])],
  ] as const)('refuses %s without touching the database', async (_name, capability, call) => {
    vi.mocked(assertEntitled).mockClear();
    db.from.mockClear();

    const result = await call();

    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toContain('on hold');
    expect(assertEntitled).toHaveBeenCalledWith(expect.anything(), capability);
    expect(db.from).not.toHaveBeenCalled();
  });
});
