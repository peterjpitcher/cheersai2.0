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
vi.mock('@/lib/meta/marketing', () => ({
  pauseMetaObject: vi.fn(),
  readMetaObjectStatus: vi.fn(),
  fetchMetaAdAccountSpendStatus: vi.fn(),
  MetaApiError: class MetaApiError extends Error {
    constructor(message: string, public code: number, public subcode?: number) {
      super(message);
    }
  },
}));

import { deleteCampaign } from '@/app/(app)/campaigns/actions';
import * as marketing from '@/lib/meta/marketing';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { campaignsDb, type Row } from '../../helpers/campaigns-db';

function setUp(campaign: Row) {
  const db = campaignsDb({
    meta_campaigns: [{ id: 'c1', account_id: 'brand-1', status: 'ACTIVE', meta_campaign_id: 'm1', ...campaign }],
    meta_ad_accounts: [{ account_id: 'brand-1', meta_account_id: 'act_1' }],
  });
  vi.mocked(createServiceSupabaseClient).mockReturnValue(db.client as never);
  return db;
}

const missing = () => new marketing.MetaApiError('Object does not exist', 100, 33);

beforeEach(() => {
  vi.resetAllMocks();
  auth.role = 'owner';
  vi.mocked(marketing.pauseMetaObject).mockResolvedValue(undefined);
  vi.mocked(marketing.readMetaObjectStatus).mockResolvedValue({ status: 'PAUSED', effectiveStatus: 'PAUSED' });
  vi.mocked(marketing.fetchMetaAdAccountSpendStatus).mockResolvedValue({
    accountStatus: 1,
    spendCapMinor: null,
    amountSpentMinor: 0,
  });
});

describe('deleteCampaign', () => {
  it('pauses on Meta, reads it back, then hides the row and keeps it', async () => {
    const db = setUp({});

    await expect(deleteCampaign('c1')).resolves.toEqual({ success: true });

    expect(marketing.pauseMetaObject).toHaveBeenCalledWith('m1', 'token');
    expect(marketing.readMetaObjectStatus).toHaveBeenCalledWith('m1', 'token');
    expect(db.tables.meta_campaigns).toHaveLength(1);
    expect(db.tables.meta_campaigns![0]).toMatchObject({ status: 'PAUSED', archived_at: expect.any(String) });
  });

  it.each([
    ['the pause fails and Meta still reports it on', () => {
      vi.mocked(marketing.pauseMetaObject).mockRejectedValue(new Error('rate limit'));
      vi.mocked(marketing.readMetaObjectStatus).mockResolvedValue({ status: 'ACTIVE', effectiveStatus: 'ACTIVE' });
    }],
    ['Meta cannot be reached', () => {
      vi.mocked(marketing.pauseMetaObject).mockRejectedValue(new Error('fetch failed'));
      vi.mocked(marketing.readMetaObjectStatus).mockRejectedValue(new Error('fetch failed'));
    }],
    ['the pause is accepted but Meta still reports it on', () => {
      vi.mocked(marketing.readMetaObjectStatus).mockResolvedValue({ status: 'ACTIVE', effectiveStatus: 'ACTIVE' });
    }],
    ['the campaign looks missing and the ad account cannot be read either', () => {
      vi.mocked(marketing.pauseMetaObject).mockRejectedValue(missing());
      vi.mocked(marketing.readMetaObjectStatus).mockRejectedValue(missing());
      vi.mocked(marketing.fetchMetaAdAccountSpendStatus).mockRejectedValue(new Error('no permission'));
    }],
  ])('refuses and says so when %s', async (_name, arrange) => {
    const db = setUp({});
    arrange();

    const result = await deleteCampaign('c1');

    expect(result).toEqual({ error: expect.stringContaining('Not deleted') });
    expect(db.tables.meta_campaigns![0]).toMatchObject({ status: 'NEEDS_ATTENTION', archived_at: null });
  });

  it('treats a campaign Meta no longer has as stopped', async () => {
    const db = setUp({});
    vi.mocked(marketing.pauseMetaObject).mockRejectedValue(missing());
    vi.mocked(marketing.readMetaObjectStatus).mockRejectedValue(missing());

    await expect(deleteCampaign('c1')).resolves.toEqual({ success: true });
    expect(db.tables.meta_campaigns![0]!.archived_at).toEqual(expect.any(String));
  });

  it('deletes a draft that never reached Meta, without calling Meta', async () => {
    const db = setUp({ status: 'DRAFT', meta_campaign_id: null });

    await expect(deleteCampaign('c1')).resolves.toEqual({ success: true });

    expect(db.tables.meta_campaigns).toHaveLength(0);
    expect(marketing.pauseMetaObject).not.toHaveBeenCalled();
  });

  it('refuses while the campaign is being published', async () => {
    const db = setUp({ status: 'DRAFT', meta_campaign_id: null, publish_started_at: new Date().toISOString() });

    await expect(deleteCampaign('c1')).resolves.toEqual({ error: expect.stringContaining('Something else is running') });
    expect(db.tables.meta_campaigns).toHaveLength(1);
  });

  it('says the ads are stopped when the row cannot be hidden', async () => {
    const db = setUp({});
    db.fail({ table: 'meta_campaigns', operation: 'update', when: (payload) => typeof payload.archived_at === 'string' });

    await expect(deleteCampaign('c1')).resolves.toEqual({ error: expect.stringContaining('stopped on Meta') });
  });

  it('is refused for a member, before anything is read or sent', async () => {
    const db = setUp({});
    auth.role = 'member';

    await expect(deleteCampaign('c1')).resolves.toEqual({ error: expect.stringContaining('owner') });
    expect(marketing.pauseMetaObject).not.toHaveBeenCalled();
    expect(db.tables.meta_campaigns![0]!.archived_at).toBeUndefined();
  });
});
