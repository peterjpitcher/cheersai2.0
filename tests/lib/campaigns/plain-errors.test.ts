import './paid-ads-mocks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pauseCampaign } from '@/app/(app)/campaigns/[id]/actions';
import { checkCampaignOnMeta, resumeCampaign, updateCampaignBudget } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import { deleteCampaign } from '@/app/(app)/campaigns/actions';
import * as marketing from '@/lib/meta/marketing';

import { paidAdsWorld } from '../../helpers/paid-ads-world';

const terms = { budgetType: 'LIFETIME', budgetAmount: 100, startDate: '2999-01-01', endDate: '2999-01-10' };
const change = { budgetAmount: 200, endDate: '2999-01-10' };
const TECHNICAL = /connection reset|x_y/;

type World = ReturnType<typeof paidAdsWorld>;
const technical = () => new Error('(#100) Invalid parameter x_y');
const breakMeta = (fn: unknown) => vi.mocked(fn as () => Promise<unknown>).mockRejectedValue(technical());
const breakDb = (world: World, table: string, operation: 'select' | 'update' | 'delete') =>
  world.db.fail({ table, operation, times: 9 });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

const cases: Array<[string, Parameters<typeof paidAdsWorld>[0], (world: World) => void, () => Promise<unknown>]> = [
  ['pause, campaign read', {}, (w) => breakDb(w, 'meta_campaigns', 'select'), () => pauseCampaign('c1')],
  ['resume, claim', {}, (w) => breakDb(w, 'meta_campaigns', 'update'), () => resumeCampaign('c1', terms)],
  ['resume, ads account', {}, (w) => breakDb(w, 'meta_ad_accounts', 'select'), () => resumeCampaign('c1', terms)],
  ['check on Meta, status', {}, () => breakMeta(marketing.readMetaObjectStatus), () => checkCampaignOnMeta('c1')],
  ['resume, budget read', {}, () => breakMeta(marketing.readMetaBudget), () => resumeCampaign('c1', terms)],
  ['resume, switch on', {}, () => breakMeta(marketing.setMetaObjectStatus), () => resumeCampaign('c1', terms)],
  ['budget, read', {}, () => breakMeta(marketing.readMetaBudget), () => updateCampaignBudget('c1', change)],
  ['budget, write', {}, () => breakMeta(marketing.updateMetaBudget), () => updateCampaignBudget('c1', change)],
  ['budget, save', {}, (w) => breakDb(w, 'ad_sets', 'update'), () => updateCampaignBudget('c1', change)],
  ['delete, claim', {}, (w) => breakDb(w, 'meta_campaigns', 'update'), () => deleteCampaign('c1')],
  ['delete, ads account', {}, (w) => breakDb(w, 'meta_ad_accounts', 'select'), () => deleteCampaign('c1')],
  ['delete, pause refused', { campaign: { status: 'ACTIVE' } }, () => breakMeta(marketing.pauseMetaObject), () => deleteCampaign('c1')],
];

describe('technical text stays out of what an owner reads', () => {
  it.each(cases)('%s', async (_name, options, broken, act) => {
    const world = paidAdsWorld(options);
    broken(world);

    const result = await act();

    expect(JSON.stringify(result)).not.toMatch(TECHNICAL);
    expect(String(world.row()?.publish_error ?? '')).not.toMatch(TECHNICAL);
  });
});
