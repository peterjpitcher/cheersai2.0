import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/meta/marketing', () => ({
  fetchMetaObjectInsights: vi.fn(),
  MetaApiError: class MetaApiError extends Error {},
}));
vi.mock('@/lib/meta/ad-account-tokens', () => ({
  getMetaAdAccountTokens: async () => ({ accessToken: 'token', conversionsApiToken: null }),
}));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: vi.fn() }));

import { countCampaignsThatCanSpend } from '@/lib/campaigns/live-spend';
import { syncMetaCampaignPerformance } from '@/lib/campaigns/performance-sync';
import { fetchMetaObjectInsights } from '@/lib/meta/marketing';

import { campaignsDb, type Row } from '../../helpers/campaigns-db';

const insights = (spend: number) => ({
  spend, impressions: 0, reach: 0, clicks: 0, reactions: 0, comments: 0, shares: 0, ctr: 0, cpc: 0,
  conversions: 0, costPerConversion: 0, conversionRate: 0, status: 'ACTIVE',
});

function setUp(campaign: Row) {
  return campaignsDb({
    meta_campaigns: [{
      id: 'c1', account_id: 'brand-1', status: 'ACTIVE', meta_campaign_id: 'm1', campaign_kind: 'evergreen',
      start_date: '2027-03-01', end_date: '2027-03-31', ...campaign,
    }],
    meta_ad_accounts: [{ account_id: 'brand-1', token_expires_at: '2999-01-01T00:00:00.000Z' }],
    accounts: [{ id: 'brand-1', timezone: 'Europe/London' }],
  });
}
const sync = (db: ReturnType<typeof setUp>) =>
  syncMetaCampaignPerformance('c1', { accountId: 'brand-1', supabase: db.client as never });
const status = (db: ReturnType<typeof setUp>) => db.tables.meta_campaigns![0]!.status;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.mocked(fetchMetaObjectInsights).mockImplementation(async (_id, _token, range) => insights(range ? 0 : 5));
});
afterEach(() => vi.useRealTimers());

describe('a campaign past its end date', () => {
  it.each([
    ['23:30 on the last day in London', '2027-03-31T22:30:00Z', 'ACTIVE'],
    ['just after midnight in London on the eighth day, still the seventh in UTC', '2027-04-07T23:30:00Z', 'COMPLETED'],
    ['late on the seventh day after', '2027-04-07T22:30:00Z', 'ACTIVE'],
  ])('at %s', async (_name, now, expected) => {
    vi.setSystemTime(new Date(now));
    const db = setUp({});

    await sync(db);

    expect(status(db)).toBe(expected);
  });

  it('needs attention while Meta reports spend since the end date', async () => {
    vi.setSystemTime(new Date('2027-04-05T12:00:00Z'));
    vi.mocked(fetchMetaObjectInsights).mockResolvedValue(insights(5));
    const db = setUp({});

    await sync(db);

    expect(status(db)).toBe('NEEDS_ATTENTION');
  });

  it('completes a paused campaign with earlier spend after the end date, and does not flag it again', async () => {
    vi.setSystemTime(new Date('2027-04-10T12:00:00Z'));
    vi.mocked(fetchMetaObjectInsights).mockResolvedValue({ ...insights(5), status: 'PAUSED' });
    const db = setUp({ status: 'PAUSED' });

    await sync(db);
    await sync(db);

    expect(status(db)).toBe('COMPLETED');
  });

  it('never completes a food booking campaign, which gains new weeks', async () => {
    vi.setSystemTime(new Date('2027-04-05T12:00:00Z'));
    const db = setUp({ campaign_kind: 'food_booking' });

    await sync(db);

    expect(status(db)).toBe('ACTIVE');
  });
});

describe('campaigns that can still spend', () => {
  it('counts anything that may be spending and leaves out what cannot', async () => {
    const base = { account_id: 'brand-1', meta_status: null, campaign_kind: 'evergreen', end_date: '2999-01-01' };
    const db = campaignsDb({
      meta_campaigns: [
        { ...base, id: 'live', status: 'ACTIVE' },
        { ...base, id: 'unsure-and-past', status: 'NEEDS_ATTENTION', end_date: '2020-01-01' },
        { ...base, id: 'on-at-meta', status: 'PAUSED', meta_status: 'WITH_ISSUES' },
        { ...base, id: 'food', status: 'ACTIVE', campaign_kind: 'food_booking', end_date: '2020-01-01' },
        { ...base, id: 'finished', status: 'COMPLETED' },
        { ...base, id: 'ended', status: 'ACTIVE', end_date: '2020-01-01' },
        { ...base, id: 'deleted', status: 'ACTIVE', archived_at: '2027-01-01T00:00:00Z' },
      ],
    });

    await expect(countCampaignsThatCanSpend(db.client as never, 'brand-1')).resolves.toBe(4);
  });
});

describe('a sync where Meta fails for one ad set', () => {
  it('still syncs the others and says how many failed', async () => {
    vi.setSystemTime(new Date('2027-03-10T12:00:00Z'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const db = setUp({});
    db.tables.ad_sets = [
      { id: 's1', campaign_id: 'c1', meta_adset_id: 'broken' },
      { id: 's2', campaign_id: 'c1', meta_adset_id: 'fine' },
    ];
    vi.mocked(fetchMetaObjectInsights).mockImplementation(async (id) => {
      if (id === 'broken') throw new Error('rate limit');
      return insights(5);
    });

    await expect(sync(db)).resolves.toMatchObject({ campaignSynced: true, adSetsSynced: 1, failed: 1 });
  });
});
