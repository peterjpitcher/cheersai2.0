import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sync: vi.fn(), optimise: vi.fn() }));
vi.mock('@/lib/security/cron-auth', () => ({ verifyCronAuth: () => ({ authorised: true }) }));
vi.mock('@/lib/campaigns/performance-sync', () => ({ syncMetaCampaignPerformance: mocks.sync }));
vi.mock('@/lib/campaigns/optimisation', () => ({ runMetaCampaignOptimisation: mocks.optimise }));
vi.mock('@/lib/meta/ad-account-tokens', () => ({
  getMetaAdAccountTokens: async () => ({ accessToken: 'token', conversionsApiToken: null }),
}));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: vi.fn() }));

import { GET as optimise } from '@/app/api/cron/optimise-meta-campaigns/route';
import { GET as sync } from '@/app/api/cron/sync-meta-campaigns/route';
import { buildCampaignDashboard } from '@/lib/campaigns/dashboard';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { campaignsDb } from '../helpers/campaigns-db';

const row = (id: string, status: string, archived: string | null = null) => ({
  id, account_id: 'brand-1', status, meta_campaign_id: `meta-${id}`, archived_at: archived,
});

function setUp() {
  const db = campaignsDb({
    meta_campaigns: [row('live', 'ACTIVE'), row('unsure', 'NEEDS_ATTENTION'), row('removed', 'PAUSED', '2027-01-01')],
    meta_ad_accounts: [{ account_id: 'brand-1', setup_complete: true }],
    accounts: [],
  });
  vi.mocked(createServiceSupabaseClient).mockReturnValue(db.client as never);
  return db;
}
const request = () => new Request('https://example.test/api/cron');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sync.mockResolvedValue({ failed: 0 });
  mocks.optimise.mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('the nightly jobs', () => {
  it('syncs a campaign that needs attention and skips a removed one', async () => {
    setUp();

    await sync(request());

    expect(mocks.sync.mock.calls.map((call) => call[0])).toEqual(['live', 'unsure']);
  });

  it.each([
    ['sync', sync],
    ['optimise', optimise],
  ])('the %s job reports a failed campaign load as an error', async (_name, run) => {
    setUp().fail({ table: 'meta_campaigns', operation: 'select' });

    expect((await run(request())).status).toBe(500);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.optimise).not.toHaveBeenCalled();
  });
});

describe('the dashboard', () => {
  const campaign = (id: string, status: string, archivedAt: Date | null = null) =>
    ({
      id, name: id, status, archivedAt, metaStatus: null, endDate: '2999-01-01', startDate: '2027-01-01',
      campaignKind: 'evergreen', budgetType: 'LIFETIME', budgetAmount: 100, adSets: [],
      performance: { spend: 10, impressions: 0, reach: 0, clicks: 0, conversions: 0, ctr: 0, cpc: 0 },
    }) as never;

  it('keeps a removed campaign in spend but out of the list and counts', () => {
    const dashboard = buildCampaignDashboard([campaign('live', 'ACTIVE'), campaign('removed', 'PAUSED', new Date())]);

    expect(dashboard.campaigns.map((item) => item.id)).toEqual(['live']);
    expect(dashboard.totals.campaigns).toBe(1);
    expect(dashboard.totals.spend).toBe(20);
  });

  it.each([
    ['NEEDS_ATTENTION', 'attention'],
    ['COMPLETED', 'finished'],
  ])('shows %s as %s', (status, kind) => {
    const dashboard = buildCampaignDashboard([campaign('c1', status)]);

    expect(dashboard.campaigns[0]!.deliveryStatus.kind).toBe(kind);
  });
});
