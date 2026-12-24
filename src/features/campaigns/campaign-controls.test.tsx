// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }));
vi.mock('@/app/(app)/campaigns/actions', () => ({}));
vi.mock('@/app/(app)/campaigns/[id]/actions', () => ({}));
vi.mock('@/app/(app)/campaigns/[id]/lifecycle-actions', () => ({}));
vi.mock('@/env', () => ({ env: { server: {}, client: {} }, featureFlags: { foodBooking: false } }));

import { buildCampaignDashboard } from '@/lib/campaigns/dashboard';

import { CampaignActions } from './CampaignActions';
import { CampaignDashboard } from './CampaignDashboard';

afterEach(() => cleanup());

const terms = { budgetType: 'LIFETIME', budgetAmount: 100, startDate: '2020-01-01', endDate: '2020-01-10' };
const actions = (props: Record<string, unknown>) => (
  <CampaignActions
    campaignId="c1"
    status="ACTIVE"
    hasMetaCampaign
    isOwner
    terms={terms}
    campaignKind="evergreen"
    {...props}
  />
);

describe('a campaign past its end date', () => {
  it('has no Pause button once Meta no longer reports it on', () => {
    render(actions({ finished: true, metaOn: false }));

    expect(screen.queryByRole('button', { name: /pause campaign/i })).toBeNull();
  });

  it('keeps the Pause button while Meta says it is still on', () => {
    render(actions({ finished: true, metaOn: true }));

    expect(screen.getByRole('button', { name: /pause campaign/i })).toBeTruthy();
  });
});

const performance = {
  spend: 0, impressions: 0, reach: 0, clicks: 0, reactions: 0, comments: 0, shares: 0, conversions: 0, ctr: 0, cpc: 0,
  costPerConversion: 0, conversionRate: 0,
};
const campaign = (over: Record<string, unknown> = {}) =>
  ({
    id: 'c1', name: 'Quiz', status: 'ACTIVE', archivedAt: null, metaStatus: null, startDate: '2020-01-01',
    endDate: '2999-01-01', campaignKind: 'evergreen', budgetType: 'LIFETIME', budgetAmount: 100, adSets: [],
    performance, ...over,
  }) as never;

describe('delivery status past the end date', () => {
  it('does not call a food booking campaign finished, as it gains new weeks', () => {
    const [item] = buildCampaignDashboard([campaign({ campaignKind: 'food_booking', endDate: '2020-01-10' })]).campaigns;

    expect(item!.deliveryStatus.finished).toBe(false);
  });

  it('says when Meta still reports a finished campaign as on', () => {
    const [item] = buildCampaignDashboard([campaign({ endDate: '2020-01-10', metaStatus: 'ACTIVE' })]).campaigns;

    expect(item!.deliveryStatus).toMatchObject({ label: 'Finished', detail: expect.stringContaining('still') });
  });
});

describe('switching on a replacement ad', () => {
  const recommendation = {
    id: 'r1', campaignId: 'c1', actionType: 'copy_rewrite', status: 'applied', reason: 'Tired copy',
    severity: 'medium', replacementAdId: 'ad-2', replacementAdStatus: 'PAUSED', createdAt: new Date(),
    recommendationPayload: { proposed: { headline: 'H', primaryText: 'P', description: 'D', cta: 'BOOK_NOW' } },
  } as never;
  const dashboard = () => buildCampaignDashboard([campaign()], [recommendation]);
  const button = () => screen.queryAllByRole('button', { name: /switch on replacement ad/i });

  it('is offered to an owner', () => {
    render(<CampaignDashboard dashboard={dashboard()} isOwner />);

    expect(button().length).toBeGreaterThan(0);
  });

  it('is not offered to a member', () => {
    render(<CampaignDashboard dashboard={dashboard()} isOwner={false} />);

    expect(button()).toHaveLength(0);
  });
});
