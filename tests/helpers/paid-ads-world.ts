/**
 * A campaign in the in-memory database together with a stateful stand-in for Meta, so a test
 * can ask what Meta is really doing and compare it with what the row says. A hook can run a
 * second owner action just before any Meta call made by the first.
 */
import { vi } from 'vitest';

import * as marketing from '@/lib/meta/marketing';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { campaignsDb, type Row } from './campaigns-db';

interface MetaObject {
  type: 'campaign' | 'adset' | 'ad';
  status: string;
  budget: number | null;
  endTime: string | null;
}

export interface WorldOptions {
  campaign?: Row;
  /** One entry per ad set; defaults to a single stage. */
  stages?: Row[];
  ad?: Row;
  /** Whether the campaign, ad sets and ads already exist on Meta. */
  onMeta?: boolean;
}

const STAGE = { name: 'Stage', phase_start: '2999-01-01', phase_end: '2999-01-10' };

export function paidAdsWorld(options: WorldOptions = {}) {
  const onMeta = options.onMeta ?? true;
  const stages = options.stages ?? [{}];
  const status = (options.campaign?.status as string) ?? (onMeta ? 'PAUSED' : 'DRAFT');
  const budget = Number(options.campaign?.budget_amount ?? 100);
  const share = Math.floor((budget * 100) / stages.length) / 100;

  const db = campaignsDb({
    meta_campaigns: [{
      id: 'c1', account_id: 'brand-1', status, meta_status: null, meta_campaign_id: onMeta ? 'mc' : null, name: 'Quiz',
      objective: 'OUTCOME_TRAFFIC', special_ad_category: 'NONE', campaign_kind: 'evergreen', budget_type: 'LIFETIME',
      budget_amount: budget, start_date: '2999-01-01', end_date: '2999-01-10', publish_started_at: null, archived_at: null,
      destination_url: 'https://vip-club.uk/x', source_snapshot: {}, ...options.campaign,
    }],
    ad_sets: stages.map((stage, index) => ({
      id: `s${index + 1}`, campaign_id: 'c1', meta_adset_id: onMeta ? `ms${index + 1}` : null,
      budget_amount: onMeta ? share : null, ads_stop_time: null, targeting: {}, optimisation_goal: 'LINK_CLICKS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP', adset_media_asset_id: 'asset-1', ...STAGE, ...stage,
    })),
    ads: stages.map((_stage, index) => ({
      id: `a${index + 1}`, adset_id: `s${index + 1}`, meta_ad_id: onMeta ? `ma${index + 1}` : null,
      meta_creative_id: null, status: onMeta ? 'ACTIVE' : 'DRAFT', meta_status: null, name: 'Ad', headline: 'H',
      primary_text: 'P', description: 'D', cta: 'LEARN_MORE', media_asset_id: null, ...options.ad,
    })),
    meta_ad_accounts: [{
      account_id: 'brand-1', meta_account_id: 'act_1', conversion_optimisation_enabled: false,
      token_expires_at: '2999-01-01T00:00:00.000Z',
    }],
    accounts: [{ id: 'brand-1', timezone: 'Europe/London' }],
    social_connections: [{ account_id: 'brand-1', provider: 'facebook', metadata: { pageId: 'page' } }],
    posting_defaults: [{ account_id: 'brand-1', venue_latitude: 51.4, venue_longitude: -0.5 }],
    media_assets: [{ id: 'asset-1', account_id: 'brand-1', storage_path: 'a.jpg' }],
  });
  vi.mocked(createServiceSupabaseClient).mockReturnValue(db.client as never);

  const objects: Record<string, MetaObject> = {};
  if (onMeta) {
    const on = status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED';
    objects.mc = { type: 'campaign', status: on, budget: null, endTime: null };
    stages.forEach((_stage, index) => {
      objects[`ms${index + 1}`] = { type: 'adset', status: on, budget: Math.round(share * 100), endTime: null };
      objects[`ma${index + 1}`] = { type: 'ad', status: on, budget: null, endTime: null };
    });
  }

  const calls: string[] = [];
  let hook: { at: number; run: () => Promise<unknown> } | null = null;
  let created = 0;

  /** Every Meta call passes through here first. */
  async function tick(name: string) {
    const index = calls.push(name) - 1;
    if (hook && index === hook.at) {
      const { run } = hook;
      hook = null;
      await run();
    }
  }
  const create = (type: MetaObject['type'], budgetPence: number | null, on = 'PAUSED') => {
    const id = `new-${type}-${++created}`;
    objects[id] = { type, status: on, budget: budgetPence, endTime: null };
    return { id };
  };
  const pence = (params: { dailyBudget?: number; lifetimeBudget?: number }) => {
    const value = params.dailyBudget ?? params.lifetimeBudget;
    return value === undefined ? null : Math.round(value * 100);
  };
  const find = (id: string) => {
    const object = objects[id];
    if (!object) throw new marketing.MetaApiError('Object does not exist', 100, 33);
    return object;
  };
  const insights = () => ({
    spend: 0, impressions: 0, reach: 0, clicks: 0, reactions: 0, comments: 0, shares: 0, ctr: 0, cpc: 0,
    conversions: 0, costPerConversion: 0, conversionRate: 0,
  });

  /** A second action can start just before Meta acts, or after it has and before the caller knows. */
  function meta(fn: unknown, name: (...args: unknown[]) => string, effect: (...args: unknown[]) => unknown) {
    vi.mocked(fn as (...args: unknown[]) => unknown).mockImplementation(async (...args: unknown[]) => {
      await tick(name(...args));
      const result = effect(...args);
      await tick(`after ${name(...args)}`);
      return result;
    });
  }

  meta(marketing.createMetaCampaign, () => 'createCampaign', () => create('campaign', null));
  meta(marketing.createMetaAdSet, () => 'createAdSet', (params) => create('adset', pence(params as { dailyBudget?: number })));
  meta(marketing.createMetaAdCreative, () => 'createCreative', () => ({ id: 'creative' }));
  meta(marketing.createMetaAd, () => 'createAd', () => create('ad', null));
  meta(marketing.uploadMetaImage, () => 'upload', () => ({ hash: 'hash' }));
  meta(marketing.pauseMetaObject, (id) => `pause ${id}`, (id) => void (find(id as string).status = 'PAUSED'));
  meta(marketing.setMetaObjectStatus, (id, _t, value) => `set ${id} ${value}`,
    (id, _t, value) => void (find(id as string).status = value as string));
  meta(marketing.readMetaObjectStatus, (id) => `read ${id}`,
    (id) => ({ status: find(id as string).status, effectiveStatus: find(id as string).status }));
  meta(marketing.readMetaBudget, (id) => `readBudget ${id}`, (id) => {
    const object = find(id as string);
    return { dailyBudgetMinor: object.budget, lifetimeBudgetMinor: object.budget, endTime: object.endTime };
  });
  meta(marketing.updateMetaBudget, (id) => `budget ${id}`, (id, _t, change) => {
    const next = change as { dailyBudget?: number; lifetimeBudget?: number; endTime?: string };
    const object = find(id as string);
    object.budget = pence(next) ?? object.budget;
    object.endTime = next.endTime ?? object.endTime;
  });
  meta(marketing.fetchMetaObjectInsights, (id) => `insights ${id}`,
    (id) => ({ ...insights(), status: find(id as string).status }));
  const on = (fn: unknown) => vi.mocked(fn as (...args: unknown[]) => unknown);
  on(marketing.fetchMetaAdAccountSpendStatus).mockResolvedValue({ accountStatus: 1, spendCapMinor: null, amountSpentMinor: 0 });
  on(marketing.searchMetaGeoLocations).mockResolvedValue([]);

  const row = (): Row | undefined => db.tables.meta_campaigns![0];

  return {
    db,
    objects,
    calls,
    row,
    hookAt(at: number, run: () => Promise<unknown>) {
      hook = { at, run };
    },
    /** Meta campaigns that are switched on. */
    liveOnMeta: () => Object.entries(objects).filter(([, o]) => o.type === 'campaign' && o.status === 'ACTIVE').map(([id]) => id),
    adSetBudgetPence: () =>
      db.tables.ad_sets!.map((set) => objects[set.meta_adset_id as string]?.budget ?? 0).reduce((a, b) => a + b, 0),
  };
}
