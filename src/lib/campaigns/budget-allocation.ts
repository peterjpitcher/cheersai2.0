/**
 * How a campaign's budget is shared between its ad sets. Publishing and editing the budget
 * both use this, so Meta holds the same split either way.
 */

export interface BudgetCampaign {
  budget_type: string;
  budget_amount: number;
  start_date: string;
  end_date: string | null;
}

export interface BudgetAdSet {
  id: string;
  name: string;
  budget_amount: number | null;
  phase_start: string | null;
  phase_end: string | null;
}

function weightAdSet(adSet: BudgetAdSet): number {
  const name = adSet.name.toLowerCase();
  if (name.includes('run-up') || name.includes('run up')) return 3;
  if (name.includes('day before')) return 1;
  if (name.includes('day of')) return 1;
  return 1;
}

function resolveAdSetBudgetRange(adSet: BudgetAdSet, campaign: BudgetCampaign): { start: string; end: string } {
  const start = adSet.phase_start ?? campaign.start_date;
  const end = adSet.phase_end ?? adSet.phase_start ?? campaign.end_date ?? start;
  return { start, end };
}

export function hasSequentialNonOverlappingSchedule(campaign: BudgetCampaign, adSets: BudgetAdSet[]): boolean {
  if (adSets.length <= 1) return true;

  const ranges = adSets
    .map((adSet) => resolveAdSetBudgetRange(adSet, campaign))
    .sort((a, b) => a.start.localeCompare(b.start));

  return ranges.every((range, index) => {
    if (index === 0) return true;
    const previous = ranges[index - 1]!;
    return previous.end < range.start;
  });
}

export function allocateAdSetBudgets(campaign: BudgetCampaign, adSets: BudgetAdSet[]): Map<string, number> {
  const budgets = new Map<string, number>();
  const campaignBudgetPence = Math.max(0, Math.round(Number(campaign.budget_amount) * 100));

  if (adSets.length === 0 || campaignBudgetPence <= 0) return budgets;

  let explicitPence = 0;
  const implicitAdSets: BudgetAdSet[] = [];

  for (const adSet of adSets) {
    if (adSet.budget_amount !== null && adSet.budget_amount !== undefined) {
      const budgetPence = Math.max(0, Math.round(Number(adSet.budget_amount) * 100));
      budgets.set(adSet.id, budgetPence / 100);
      explicitPence += budgetPence;
    } else {
      implicitAdSets.push(adSet);
    }
  }

  if (implicitAdSets.length === 0) return budgets;

  if (campaign.budget_type === 'DAILY' && hasSequentialNonOverlappingSchedule(campaign, implicitAdSets)) {
    for (const adSet of implicitAdSets) {
      budgets.set(adSet.id, campaignBudgetPence / 100);
    }
    return budgets;
  }

  const remainingPence = Math.max(0, campaignBudgetPence - explicitPence);
  const penceToAllocate = remainingPence > 0 ? remainingPence : campaignBudgetPence;
  const weights = implicitAdSets.map(weightAdSet);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || implicitAdSets.length;

  // Work entirely in pence so the stored ad-set budgets sum to exactly penceToAllocate and never
  // exceed the campaign budget, while each ad set still gets Meta's per-ad-set minimum.
  const MIN_AD_SET_PENCE = 100; // £1: Meta's documented per-ad-set floor.

  // If the budget can't give every ad set the minimum, fall back to an even split. Meta enforces
  // its own minimum at create time and surfaces a clear error if the budget is genuinely too small
  // for this many ad sets.
  if (penceToAllocate < MIN_AD_SET_PENCE * implicitAdSets.length) {
    const evenPence = Math.max(MIN_AD_SET_PENCE, Math.floor(penceToAllocate / implicitAdSets.length));
    for (const adSet of implicitAdSets) {
      budgets.set(adSet.id, evenPence / 100);
    }
    return budgets;
  }

  let allocatedPence = 0;
  implicitAdSets.forEach((adSet, index) => {
    const isLast = index === implicitAdSets.length - 1;
    if (isLast) {
      // Remainder: guaranteed >= MIN because earlier shares reserved the minimum for the rest.
      budgets.set(adSet.id, Math.max(MIN_AD_SET_PENCE, penceToAllocate - allocatedPence) / 100);
      return;
    }
    // Reserve the minimum for every remaining ad set so the last can never underflow, and account
    // the floored amount actually stored: a raw un-floored share would let the total drift above
    // the campaign budget once small shares are floored up to £1.
    const remainingAfterThis = implicitAdSets.length - index - 1;
    const maxThisPence = penceToAllocate - allocatedPence - remainingAfterThis * MIN_AD_SET_PENCE;
    const weightedPence = Math.floor((penceToAllocate * weights[index]!) / totalWeight);
    const sharePence = Math.min(Math.max(MIN_AD_SET_PENCE, weightedPence), maxThisPence);
    allocatedPence += sharePence;
    budgets.set(adSet.id, sharePence / 100);
  });

  return budgets;
}

/**
 * Each ad set's share in pence, from the fixed stage weights and the campaign total alone.
 * Amounts already stored on the ad sets are ignored: they may be out of date.
 */
export function splitBudgetPence(campaign: BudgetCampaign, adSets: BudgetAdSet[]): Map<string, number> {
  // Ordered first, so an odd penny goes to the same ad set every time.
  const ordered = [...adSets].sort(
    (a, b) => (a.phase_start ?? '').localeCompare(b.phase_start ?? '') || a.id.localeCompare(b.id),
  );
  const shares = allocateAdSetBudgets(campaign, ordered.map((adSet) => ({ ...adSet, budget_amount: null })));
  return new Map(Array.from(shares, ([id, pounds]) => [id, Math.round(pounds * 100)]));
}

/**
 * The one check between a split and Meta: what the ad sets would spend must be exactly the
 * confirmed amount. Daily budgets for stages that run one after another each carry the whole
 * daily amount; every other split must add up to it.
 */
export function splitError(
  campaign: BudgetCampaign,
  adSets: BudgetAdSet[],
  confirmedPence: number,
  pences: number[],
): string | null {
  const wholeEach = campaign.budget_type === 'DAILY' && hasSequentialNonOverlappingSchedule(campaign, adSets);
  const matches = wholeEach
    ? pences.every((pence) => pence === confirmedPence)
    : pences.reduce((total, pence) => total + pence, 0) === confirmedPence;
  if (pences.length === adSets.length && pences.length > 0 && pences.every((pence) => pence >= 100) && matches) {
    return null;
  }
  return 'The budget is too small to share between the ad sets without spending more than it. Raise the budget.';
}
