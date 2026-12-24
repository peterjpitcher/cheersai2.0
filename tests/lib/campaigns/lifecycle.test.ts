import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'owner' as 'owner' | 'member', onHold: false }));
vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    accountId: 'brand-1',
    role: auth.role,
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
      if (auth.onHold) throw new EntitlementError('This brand is on hold.');
    }),
  };
});
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/meta/ad-account-tokens', () => ({
  getMetaAdAccountTokens: async () => ({ accessToken: 'token', conversionsApiToken: null }),
}));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/meta/marketing', () => ({
  pauseMetaObject: vi.fn(),
  setMetaObjectStatus: vi.fn(),
  readMetaObjectStatus: vi.fn(),
  readMetaBudget: vi.fn(),
  updateMetaBudget: vi.fn(),
  fetchMetaAdAccountSpendStatus: vi.fn(),
  MetaApiError: class MetaApiError extends Error {
    constructor(message: string, public code: number, public subcode?: number) {
      super(message);
    }
  },
}));

import { pauseCampaign } from '@/app/(app)/campaigns/[id]/actions';
import { checkCampaignOnMeta, resumeCampaign, setCampaignImage, updateCampaignBudget } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import * as marketing from '@/lib/meta/marketing';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { campaignsDb, type Row } from '../../helpers/campaigns-db';

const TERMS = { budgetType: 'LIFETIME', budgetAmount: 100, startDate: '2999-01-01', endDate: '2999-01-10' };
/** What Meta holds, by object id. */
let meta: Record<string, { status: string; budget: number; endTime: string | null }>;

function setUp(campaign: Row = {}, ad: Row = {}) {
  const db = campaignsDb({
    meta_campaigns: [{
      id: 'c1', account_id: 'brand-1', status: 'PAUSED', meta_campaign_id: 'mc', campaign_kind: 'evergreen',
      budget_type: 'LIFETIME', budget_amount: 100, start_date: '2999-01-01', end_date: '2999-01-10', ...campaign,
    }],
    ad_sets: [{
      id: 's1', campaign_id: 'c1', name: 'Stage', meta_adset_id: 'ms', budget_amount: 100,
      phase_start: '2999-01-01', phase_end: '2999-01-10', ads_stop_time: null,
    }],
    ads: [{ id: 'a1', adset_id: 's1', meta_ad_id: 'ma', status: 'ACTIVE', meta_status: 'ACTIVE', ...ad }],
    meta_ad_accounts: [{ account_id: 'brand-1', meta_account_id: 'act_1' }],
  });
  vi.mocked(createServiceSupabaseClient).mockReturnValue(db.client as never);
  return db;
}
const row = (db: ReturnType<typeof setUp>) => db.tables.meta_campaigns![0]!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  auth.role = 'owner';
  auth.onHold = false;
  meta = {
    mc: { status: 'PAUSED', budget: 0, endTime: null },
    ms: { status: 'PAUSED', budget: 10000, endTime: null },
    ma: { status: 'PAUSED', budget: 0, endTime: null },
  };
  vi.mocked(marketing.pauseMetaObject).mockImplementation(async (id) => void (meta[id]!.status = 'PAUSED'));
  vi.mocked(marketing.setMetaObjectStatus).mockImplementation(async (id, _t, status) => void (meta[id]!.status = status));
  vi.mocked(marketing.readMetaObjectStatus).mockImplementation(async (id) => ({
    status: meta[id]!.status,
    effectiveStatus: meta[id]!.status,
  }));
  vi.mocked(marketing.readMetaBudget).mockImplementation(async (id) => ({
    dailyBudgetMinor: null,
    lifetimeBudgetMinor: meta[id]!.budget || null,
    endTime: meta[id]!.endTime,
  }));
  vi.mocked(marketing.updateMetaBudget).mockImplementation(async (id, _t, change) => {
    if (change.lifetimeBudget) meta[id]!.budget = Math.round(change.lifetimeBudget * 100);
    if (change.endTime) meta[id]!.endTime = change.endTime;
  });
});

describe('resumeCampaign', () => {
  it('switches on the ads, the ad set and then the campaign, and records what Meta confirms', async () => {
    const db = setUp();

    await expect(resumeCampaign('c1', TERMS)).resolves.toEqual({ success: true });

    expect(vi.mocked(marketing.setMetaObjectStatus).mock.calls.map((call) => call[0])).toEqual(['ma', 'ms', 'mc']);
    expect(row(db)).toMatchObject({ status: 'ACTIVE', meta_status: 'ACTIVE' });
  });

  it('leaves a replacement ad that is waiting for approval switched off', async () => {
    setUp({}, { status: 'PAUSED' });

    await resumeCampaign('c1', TERMS);

    expect(vi.mocked(marketing.setMetaObjectStatus).mock.calls.map((call) => call[0])).toEqual(['ms', 'mc']);
  });

  it.each([
    ['a member', () => void (auth.role = 'member'), TERMS],
    ['a brand on hold', () => void (auth.onHold = true), TERMS],
    ['a different amount from the one saved', () => undefined, { ...TERMS, budgetAmount: 10 }],
    ['no confirmation', () => undefined, undefined],
    ['a different budget on Meta', () => void (meta.ms!.budget = 99999), TERMS],
    ['no budget reported by Meta', () => void (meta.ms!.budget = 0), TERMS],
  ])('switches nothing on for %s', async (_name, arrange, terms) => {
    const db = setUp();
    arrange();

    const result = await resumeCampaign('c1', terms);

    expect(result.error).toBeDefined();
    expect(marketing.setMetaObjectStatus).not.toHaveBeenCalled();
    expect(row(db).status).toBe('PAUSED');
  });

  it('refuses once the end date has passed', async () => {
    setUp({ start_date: '2020-01-01', end_date: '2020-01-10' });

    const result = await resumeCampaign('c1', { ...TERMS, startDate: '2020-01-01', endDate: '2020-01-10' });

    expect(result.error).toContain('end date has passed');
    expect(marketing.setMetaObjectStatus).not.toHaveBeenCalled();
  });

  it('pauses again when Meta does not confirm the campaign is on', async () => {
    const db = setUp();
    vi.mocked(marketing.setMetaObjectStatus).mockResolvedValue(undefined);

    const result = await resumeCampaign('c1', TERMS);

    expect(result.error).toContain('has been paused');
    expect(marketing.pauseMetaObject).toHaveBeenCalledWith('mc', 'token');
    expect(row(db).status).toBe('PAUSED');
  });
});

describe('pauseCampaign', () => {
  it('lets a brand on hold pause, and keeps a campaign that has run as paused', async () => {
    auth.onHold = true;
    meta.mc!.status = 'ACTIVE';
    const db = setUp({ status: 'ACTIVE' }, { meta_ad_id: null, status: 'DRAFT' });

    await expect(pauseCampaign('c1')).resolves.toEqual({ success: true });

    expect(row(db)).toMatchObject({ status: 'PAUSED', meta_status: 'PAUSED' });
  });

  it('returns an unfinished publish whose run has died to a draft', async () => {
    const db = setUp({ status: 'NEEDS_ATTENTION', publish_started_at: '2020-01-01T00:00:00.000Z' }, { meta_ad_id: null, status: 'DRAFT' });

    await pauseCampaign('c1');

    expect(row(db)).toMatchObject({ status: 'DRAFT', publish_started_at: null });
  });

  it('refuses a member without calling Meta', async () => {
    auth.role = 'member';
    setUp({ status: 'ACTIVE' });

    expect((await pauseCampaign('c1')).error).toContain('owner');
    expect(marketing.pauseMetaObject).not.toHaveBeenCalled();
  });

  it('says it may still be spending, and changes nothing, when Meta does not confirm', async () => {
    const db = setUp({ status: 'ACTIVE' });
    meta.mc!.status = 'ACTIVE';
    vi.mocked(marketing.pauseMetaObject).mockRejectedValue(new Error('rate limit'));

    expect((await pauseCampaign('c1')).error).toContain('may still be spending');
    expect(row(db).status).toBe('ACTIVE');
  });
});

describe('checkCampaignOnMeta', () => {
  it.each([
    ['ACTIVE', 'ACTIVE'],
    ['PAUSED', 'PAUSED'],
  ])('records what Meta says (%s)', async (onMeta, expected) => {
    meta.mc!.status = onMeta;
    const db = setUp({ status: 'NEEDS_ATTENTION' });

    expect((await checkCampaignOnMeta('c1')).success).toBe(true);
    expect(row(db).status).toBe(expected);
  });

  it('changes nothing when Meta cannot be read', async () => {
    const db = setUp({ status: 'NEEDS_ATTENTION' });
    vi.mocked(marketing.readMetaObjectStatus).mockRejectedValue(new Error('fetch failed'));

    expect((await checkCampaignOnMeta('c1')).error).toContain('nothing was changed');
    expect(row(db).status).toBe('NEEDS_ATTENTION');
  });
});

describe('updateCampaignBudget', () => {
  const change = { budgetAmount: 60, endDate: '2999-01-10' };

  it('writes to Meta, reads it back, then saves', async () => {
    const db = setUp({ status: 'ACTIVE' });

    await expect(updateCampaignBudget('c1', change)).resolves.toEqual({ success: true });

    expect(meta.ms!.budget).toBe(6000);
    expect(db.tables.ad_sets![0]!.budget_amount).toBe(60);
    expect(row(db)).toMatchObject({ budget_amount: 60, status: 'ACTIVE' });
  });

  it('moves the end date on Meta with it', async () => {
    const db = setUp();

    await updateCampaignBudget('c1', { budgetAmount: 100, endDate: '2999-01-20' });

    expect(meta.ms!.endTime).toContain('2999-01-21');
    expect(row(db).end_date).toBe('2999-01-20');
    expect(db.tables.ad_sets![0]!.phase_end).toBe('2999-01-20');
  });

  it('leaves a running campaign running when Meta refuses and nothing changed', async () => {
    meta.mc!.status = 'ACTIVE';
    const db = setUp({ status: 'ACTIVE' });
    vi.mocked(marketing.updateMetaBudget).mockRejectedValue(new Error('Budget too low'));

    const result = await updateCampaignBudget('c1', change);

    expect(result.error).toContain('still apply');
    expect(marketing.pauseMetaObject).not.toHaveBeenCalled();
    expect(row(db)).toMatchObject({ status: 'ACTIVE', budget_amount: 100 });
  });

  it('puts Meta back when the change landed there but could not be saved', async () => {
    meta.mc!.status = 'ACTIVE';
    const db = setUp({ status: 'ACTIVE' });
    db.fail({ table: 'ad_sets', operation: 'update' });

    const result = await updateCampaignBudget('c1', change);

    expect(result.error).toContain('still apply');
    expect(meta.ms!.budget).toBe(10000);
    expect(row(db)).toMatchObject({ status: 'ACTIVE', budget_amount: 100 });
  });

  function twoStages(firstEnd: string) {
    const db = setUp({ status: 'ACTIVE', start_date: '2020-01-01' });
    meta.mc!.status = 'ACTIVE';
    meta.ms!.budget = 4000;
    meta.ms2 = { status: 'ACTIVE', budget: 6000, endTime: null };
    db.tables.ad_sets![0] = { ...db.tables.ad_sets![0]!, budget_amount: 40, phase_start: '2020-01-01', phase_end: firstEnd };
    db.tables.ad_sets!.push({
      id: 's2', campaign_id: 'c1', name: 'Stage', meta_adset_id: 'ms2', budget_amount: 60,
      phase_start: '2999-01-05', phase_end: '2999-01-10', ads_stop_time: null,
    });
    return db;
  }
  const refuse = (id: string) =>
    vi.mocked(marketing.updateMetaBudget).mockImplementation(async (target, _t, value) => {
      if (target === id) throw new Error('Budget too low');
      meta[target]!.budget = Math.round(value.lifetimeBudget! * 100);
    });

  it('puts the first ad set back when Meta refuses the second, and leaves it running', async () => {
    const db = twoStages('2999-01-04');
    refuse('ms2');

    const result = await updateCampaignBudget('c1', { budgetAmount: 50, endDate: '2999-01-10' });

    expect(result.error).toContain('still apply');
    expect(meta.ms!.budget).toBe(4000);
    expect(marketing.pauseMetaObject).not.toHaveBeenCalled();
    expect(row(db)).toMatchObject({ status: 'ACTIVE', budget_amount: 100 });
  });

  it('pauses the campaign when a changed ad set cannot be put back', async () => {
    const db = twoStages('2999-01-04');
    vi.mocked(marketing.updateMetaBudget)
      .mockImplementationOnce(async () => void (meta.ms!.budget = 2000))
      .mockRejectedValue(new Error('rate limit'));

    const result = await updateCampaignBudget('c1', { budgetAmount: 50, endDate: '2999-01-10' });

    expect(result.error).toContain('only partly applied');
    expect(marketing.pauseMetaObject).toHaveBeenCalledWith('mc', 'token');
    expect(row(db).status).toBe('PAUSED');
  });

  it('leaves a finished stage alone and changes only the rest', async () => {
    const db = twoStages('2020-01-10');

    await expect(updateCampaignBudget('c1', { budgetAmount: 70, endDate: '2999-01-10' })).resolves.toEqual({ success: true });

    expect(meta.ms!.budget).toBe(4000);
    expect(meta.ms2!.budget).toBe(3000);
    expect(db.tables.ad_sets!.map((set) => set.budget_amount)).toEqual([40, 30]);
    expect((await updateCampaignBudget('c1', { budgetAmount: 40, endDate: '2999-01-10' })).error).toContain('finished stages');
  });

  it('sends the confirmed total even when no ad set budget is recorded here', async () => {
    const db = setUp({ status: 'ACTIVE' });
    db.tables.ad_sets![0]!.budget_amount = null;

    await expect(updateCampaignBudget('c1', change)).resolves.toEqual({ success: true });

    expect(meta.ms!.budget).toBe(6000);
    expect(db.tables.ad_sets![0]!.budget_amount).toBe(60);
  });

  it.each([
    ['a member', () => void (auth.role = 'member')],
    ['a brand on hold', () => void (auth.onHold = true)],
  ])('refuses %s', async (_name, arrange) => {
    setUp({ status: 'ACTIVE' });
    arrange();

    expect((await updateCampaignBudget('c1', change)).error).toBeDefined();
    expect(marketing.updateMetaBudget).not.toHaveBeenCalled();
  });
});

describe('setCampaignImage', () => {
  const own = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  function drafts(status = 'DRAFT') {
    const db = setUp({ status });
    db.tables.ad_sets![0]!.adset_media_asset_id = null;
    db.tables.media_assets = [
      { id: own, account_id: 'brand-1' },
      { id: other, account_id: 'brand-2' },
    ];
    return db;
  }

  it('gives ad sets without a picture the chosen one', async () => {
    const db = drafts();

    await expect(setCampaignImage('c1', own)).resolves.toEqual({ success: true });

    expect(db.tables.ad_sets![0]!.adset_media_asset_id).toBe(own);
  });

  it.each([
    ['another brand\'s image', 'DRAFT', other],
    ['a campaign that is not a draft', 'ACTIVE', own],
  ])('refuses %s', async (_name, status, image) => {
    const db = drafts(status);

    expect((await setCampaignImage('c1', image)).error).toBeDefined();
    expect(db.tables.ad_sets![0]!.adset_media_asset_id).toBeNull();
  });
});
