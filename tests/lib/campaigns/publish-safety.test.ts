import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'owner' as 'owner' | 'member' }));
vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    accountId: 'brand-1',
    role: auth.role,
    features: { paidAds: true },
    user: { id: 'user-1' },
    supabase: {},
  }),
}));
vi.mock('@/lib/billing/entitlement-server', () => ({
  assertEntitled: vi.fn(),
  EntitlementError: class EntitlementError extends Error {},
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/meta/ad-account-tokens', () => ({
  getMetaAdAccountTokens: async () => ({ accessToken: 'token', conversionsApiToken: null }),
}));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/publishing/audit', () => ({ logPublishAuditEvent: vi.fn() }));
vi.mock('@/lib/meta/marketing', () => ({
  createMetaCampaign: vi.fn(),
  createMetaAdSet: vi.fn(),
  createMetaAdCreative: vi.fn(),
  createMetaAd: vi.fn(),
  uploadMetaImage: vi.fn(),
  pauseMetaObject: vi.fn(),
  setMetaObjectStatus: vi.fn(),
  readMetaObjectStatus: vi.fn(),
  fetchMetaAdAccountSpendStatus: vi.fn(),
  fetchMetaAdSetSchedule: vi.fn(),
  searchMetaGeoLocations: vi.fn(),
  MetaApiError: class MetaApiError extends Error {
    constructor(message: string, public code: number, public subcode?: number) {
      super(message);
    }
  },
}));
vi.mock('@/lib/campaigns/management-tracking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/campaigns/management-tracking')>()),
  collectManagementMetaAdVariants: () => [],
  ensureManagementMetaAdVariantLinks: async (input: { sourceSnapshot: unknown }) => input.sourceSnapshot ?? {},
}));

import { publishCampaign } from '@/app/(app)/campaigns/[id]/actions';
import { assertEntitled, EntitlementError } from '@/lib/billing/entitlement-server';
import * as marketing from '@/lib/meta/marketing';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { campaignsDb, type Row } from '../../helpers/campaigns-db';

const TERMS = { budgetType: 'LIFETIME', budgetAmount: 40, startDate: '2027-01-01', endDate: '2027-01-10' };

function setUp(campaign: Row = {}) {
  const db = campaignsDb({
    meta_campaigns: [{
      id: 'c1', account_id: 'brand-1', status: 'DRAFT', meta_campaign_id: null, name: 'Quiz', objective: 'OUTCOME_TRAFFIC',
      special_ad_category: 'NONE', budget_type: 'LIFETIME', budget_amount: 40, campaign_kind: 'evergreen',
      start_date: '2027-01-01', end_date: '2027-01-10', destination_url: 'https://vip-club.uk/x', source_snapshot: {},
      ...campaign,
    }],
    ad_sets: [{
      id: 'set-1', campaign_id: 'c1', meta_adset_id: null, name: 'Set', targeting: {}, optimisation_goal: 'LINK_CLICKS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP', budget_amount: null, phase_start: '2027-01-01', phase_end: '2027-01-10',
      adset_media_asset_id: 'asset-1',
    }],
    ads: [{ id: 'ad-1', adset_id: 'set-1', meta_ad_id: null, meta_creative_id: null, name: 'Ad', headline: 'H', primary_text: 'P', description: 'D', cta: 'LEARN_MORE', media_asset_id: null }],
    meta_ad_accounts: [{ account_id: 'brand-1', meta_account_id: 'act_1', conversion_optimisation_enabled: false }],
    social_connections: [{ account_id: 'brand-1', provider: 'facebook', metadata: { pageId: 'page' } }],
    posting_defaults: [{ account_id: 'brand-1', venue_latitude: 51.4, venue_longitude: -0.5 }],
    media_assets: [{ id: 'asset-1', account_id: 'brand-1', storage_path: 'a.jpg' }],
  });
  vi.mocked(createServiceSupabaseClient).mockReturnValue(db.client as never);
  return db;
}

const row = (db: ReturnType<typeof setUp>) => db.tables.meta_campaigns![0]!;

beforeEach(() => {
  vi.resetAllMocks();
  auth.role = 'owner';
  vi.mocked(marketing.createMetaCampaign).mockResolvedValue({ id: 'm-camp' });
  vi.mocked(marketing.createMetaAdSet).mockResolvedValue({ id: 'm-set' });
  vi.mocked(marketing.createMetaAdCreative).mockResolvedValue({ id: 'm-creative' });
  vi.mocked(marketing.createMetaAd).mockResolvedValue({ id: 'm-ad' });
  vi.mocked(marketing.uploadMetaImage).mockResolvedValue({ hash: 'hash' });
  vi.mocked(marketing.pauseMetaObject).mockResolvedValue(undefined);
  vi.mocked(marketing.setMetaObjectStatus).mockResolvedValue(undefined);
  vi.mocked(marketing.readMetaObjectStatus).mockResolvedValue({ status: 'PAUSED', effectiveStatus: 'PAUSED' });
});

describe('publishing safely', () => {
  it('publishes, saves every Meta id and ends Active with the claim released', async () => {
    const db = setUp();

    await expect(publishCampaign('c1', TERMS)).resolves.toEqual({ success: true });

    expect(row(db)).toMatchObject({ status: 'ACTIVE', meta_campaign_id: 'm-camp', publish_started_at: null, publish_error: null });
    expect(db.tables.ads![0]).toMatchObject({ meta_ad_id: 'm-ad', meta_creative_id: 'm-creative' });
    expect(marketing.createMetaAd).toHaveBeenCalledWith(expect.objectContaining({ status: 'PAUSED' }));
  });

  it('creates one campaign when two publishes run at once', async () => {
    setUp();

    const results = await Promise.all([publishCampaign('c1', TERMS), publishCampaign('c1', TERMS)]);

    expect(marketing.createMetaCampaign).toHaveBeenCalledTimes(1);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(results.find((result) => result.error)?.error).toContain('already being published');
  });

  it.each([
    ['nothing was confirmed', undefined],
    ['the amount differs by a penny', { ...TERMS, budgetAmount: 40.01 }],
    ['the end date differs', { ...TERMS, endDate: '2027-01-11' }],
  ])('refuses when %s', async (_name, confirmed) => {
    setUp();

    await expect(publishCampaign('c1', confirmed)).resolves.toEqual({ error: expect.stringContaining('confirmed') });
    expect(marketing.createMetaCampaign).not.toHaveBeenCalled();
  });

  it('refuses a member and a held brand before calling Meta', async () => {
    setUp();
    auth.role = 'member';
    await expect(publishCampaign('c1', TERMS)).resolves.toEqual({ error: expect.stringContaining('owner') });

    auth.role = 'owner';
    vi.mocked(assertEntitled).mockRejectedValue(new EntitlementError('lapsed' as never));
    await expect(publishCampaign('c1', TERMS)).resolves.toHaveProperty('error');
    expect(marketing.createMetaCampaign).not.toHaveBeenCalled();
  });

  it.each(['ACTIVE', 'PAUSED', 'NEEDS_ATTENTION', 'COMPLETED'])('refuses a %s campaign', async (status) => {
    setUp({ status });

    await expect(publishCampaign('c1', TERMS)).resolves.toEqual({ error: expect.stringContaining('Only a draft') });
    expect(marketing.createMetaCampaign).not.toHaveBeenCalled();
  });

  it('saves the reason when an early check fails and leaves the draft publishable', async () => {
    const db = setUp();
    db.tables.social_connections!.length = 0;

    await publishCampaign('c1', TERMS);

    expect(row(db)).toMatchObject({ status: 'DRAFT', publish_error: expect.stringContaining('Facebook Page'), publish_started_at: null });
  });

  it('rolls back when the Meta campaign id cannot be saved', async () => {
    const db = setUp();
    db.fail({ table: 'meta_campaigns', operation: 'update', when: (payload) => 'objective' in payload });

    const result = await publishCampaign('c1', TERMS);

    expect(result.error).toBeDefined();
    expect(marketing.pauseMetaObject).toHaveBeenCalledWith('m-camp', 'token');
    expect(marketing.createMetaAdSet).not.toHaveBeenCalled();
    expect(row(db)).toMatchObject({ status: 'DRAFT', meta_campaign_id: 'm-camp' });
  });

  it('pauses the campaign again when the live status cannot be saved', async () => {
    const db = setUp();
    db.fail({ table: 'meta_campaigns', operation: 'update', when: (payload) => payload.status === 'ACTIVE' });

    const result = await publishCampaign('c1', TERMS);

    expect(result.success).toBeUndefined();
    expect(marketing.pauseMetaObject).toHaveBeenCalledWith('m-camp', 'token');
    expect(row(db).status).toBe('DRAFT');
  });

  it('shows Needs attention, never Draft, when the rollback cannot be confirmed', async () => {
    const db = setUp();
    vi.mocked(marketing.setMetaObjectStatus).mockRejectedValueOnce(new Error('rate limit'));
    vi.mocked(marketing.readMetaObjectStatus).mockRejectedValue(new Error('rate limit'));

    const result = await publishCampaign('c1', TERMS);

    expect(result.error).toContain('may be spending');
    expect(row(db)).toMatchObject({ status: 'NEEDS_ATTENTION', meta_campaign_id: 'm-camp', publish_error: expect.stringContaining('may be spending') });
  });

  it('switches nothing on when a pause clears the claim part way', async () => {
    const db = setUp();
    vi.mocked(marketing.createMetaAd).mockImplementation(async () => {
      row(db).publish_started_at = null;
      return { id: 'm-ad' };
    });

    const result = await publishCampaign('c1', TERMS);

    expect(result.error).toBeDefined();
    expect(marketing.setMetaObjectStatus).not.toHaveBeenCalled();
  });

  it('after a run that died, confirms the campaign is paused before carrying on', async () => {
    const db = setUp({ meta_campaign_id: 'm-old', publish_started_at: '2026-01-01T00:00:00.000Z' });
    vi.mocked(marketing.readMetaObjectStatus).mockResolvedValue({ status: 'ACTIVE', effectiveStatus: 'ACTIVE' });

    await expect(publishCampaign('c1', TERMS)).resolves.toEqual({ error: expect.stringContaining('did not finish') });

    expect(marketing.createMetaAdSet).not.toHaveBeenCalled();
    expect(row(db).status).toBe('NEEDS_ATTENTION');
  });

  it('after a run that died, resumes from the saved ids once paused', async () => {
    const db = setUp({ meta_campaign_id: 'm-old', publish_started_at: '2026-01-01T00:00:00.000Z' });

    await expect(publishCampaign('c1', TERMS)).resolves.toEqual({ success: true });

    expect(marketing.createMetaCampaign).not.toHaveBeenCalled();
    expect(marketing.pauseMetaObject).toHaveBeenCalledWith('m-old', 'token');
    expect(row(db).status).toBe('ACTIVE');
  });

  it('will not split a tiny total into ad set budgets that add up to more', async () => {
    const db = setUp({ budget_amount: 1.5 });
    db.tables.ad_sets!.push({ ...db.tables.ad_sets![0]!, id: 'set-2' });
    db.tables.ads!.push({ ...db.tables.ads![0]!, id: 'ad-2', adset_id: 'set-2', name: 'Ad two' });

    await expect(publishCampaign('c1', { ...TERMS, budgetAmount: 1.5 })).resolves.toEqual({ error: expect.stringContaining('too small') });
    expect(marketing.createMetaCampaign).not.toHaveBeenCalled();
  });
});
