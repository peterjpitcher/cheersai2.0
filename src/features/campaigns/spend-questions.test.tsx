// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BudgetEditor } from './BudgetEditor';
import { CampaignActions } from './CampaignActions';

// Every step that spends asks first, and saying no leaves the action uncalled.

const actions = vi.hoisted(() => ({
  publish: vi.fn(async () => ({ success: true })),
  resume: vi.fn(async () => ({ success: true })),
  budget: vi.fn(async () => ({ success: true })),
}));
vi.mock('@/app/(app)/campaigns/[id]/actions', () => ({
  publishCampaign: actions.publish,
  pauseCampaign: vi.fn(),
  syncCampaignPerformance: vi.fn(),
  updateCampaignBudget: actions.budget,
}));
vi.mock('@/app/(app)/campaigns/[id]/lifecycle-actions', () => ({
  checkCampaignOnMeta: vi.fn(),
  resumeCampaign: actions.resume,
  updateCampaignBudget: actions.budget,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

const terms = { budgetType: 'DAILY' as const, budgetAmount: 10, startDate: '2027-01-05', endDate: '2027-01-20' };
const props = { campaignId: 'c1', hasMetaCampaign: true, isOwner: true, terms, campaignKind: 'evergreen' };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const cases = [
  { name: 'publishing', ui: <CampaignActions {...props} status="DRAFT" />, open: 'Publish', agree: 'Publish and spend', action: actions.publish },
  { name: 'resuming', ui: <CampaignActions {...props} status="PAUSED" />, open: 'Resume campaign', agree: 'Resume and spend', action: actions.resume },
  { name: 'changing the budget', ui: <BudgetEditor campaignId="c1" terms={terms} campaignKind="evergreen" canChangeEndDate />, open: 'Save change', agree: 'Save and spend', action: actions.budget },
];

describe.each(cases)('$name', ({ ui, open, agree, action }) => {
  const ask = async () => {
    render(ui);
    fireEvent.click(screen.getByRole('button', { name: open }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('will spend');
    return dialog;
  };

  it.each(['Cancel', 'Escape'])('does nothing after %s', async (answer) => {
    const dialog = await ask();
    if (answer === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: answer }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(action).not.toHaveBeenCalled();
  });

  it('goes ahead after agreeing', async () => {
    await ask();
    fireEvent.click(screen.getByRole('button', { name: agree }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  });
});
