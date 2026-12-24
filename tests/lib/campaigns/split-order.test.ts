import { describe, expect, it } from 'vitest';

import { splitBudgetPence } from '@/lib/campaigns/budget-allocation';

const campaign = { budget_type: 'LIFETIME', budget_amount: 100, start_date: '2999-01-01', end_date: '2999-01-30' };
const stage = (id: string, start: string) =>
  ({ id, name: 'Stage', budget_amount: null, phase_start: start, phase_end: start });

describe('sharing a budget that does not divide evenly', () => {
  const stages = [stage('b', '2999-01-01'), stage('a', '2999-01-01'), stage('c', '2999-01-02')];

  it('gives each ad set the same amount whatever order they are read in', () => {
    const forwards = splitBudgetPence(campaign, stages);
    const backwards = splitBudgetPence(campaign, [...stages].reverse());

    expect(Object.fromEntries(backwards)).toEqual(Object.fromEntries(forwards));
  });
});
