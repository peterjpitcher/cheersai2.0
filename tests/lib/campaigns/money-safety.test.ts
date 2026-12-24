import './paid-ads-mocks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pauseCampaign, publishCampaign, syncCampaignPerformance } from '@/app/(app)/campaigns/[id]/actions';
import { checkCampaignOnMeta, resumeCampaign, updateCampaignBudget } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import { deleteCampaign } from '@/app/(app)/campaigns/actions';
import { countCampaignsThatCanSpend } from '@/lib/campaigns/live-spend';
import * as marketing from '@/lib/meta/marketing';

import { paidAdsWorld } from '../../helpers/paid-ads-world';

const terms = (amount = 100, startDate = '2999-01-01', endDate = '2999-01-10') => ({
  budgetType: 'LIFETIME', budgetAmount: amount, startDate, endDate,
});
const change = (budgetAmount: number, endDate = '2999-01-10') => ({ budgetAmount, endDate });
const PAST = { start_date: '2020-01-01', end_date: '2020-01-10' };
const PAST_STAGE = { phase_start: '2020-01-01', phase_end: '2020-01-10' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

describe('the ad set split after a failed save', () => {
  const stages = [
    { phase_start: '2999-01-01', phase_end: '2999-01-04' },
    { phase_start: '2999-01-05', phase_end: '2999-01-10' },
  ];

  it('restores the ad set rows when the campaign row cannot be saved', async () => {
    const world = paidAdsWorld({ stages });
    world.db.fail({ table: 'meta_campaigns', operation: 'update', when: (p) => 'budget_amount' in p });

    await updateCampaignBudget('c1', change(200));

    expect(world.db.tables.ad_sets!.map((s) => s.budget_amount)).toEqual([50, 50]);
    expect(world.row()!.budget_amount).toBe(100);
    expect(world.adSetBudgetPence()).toBe(10000);
  });

  it('sends the confirmed total even when the stored rows are wrong', async () => {
    const world = paidAdsWorld({ stages });
    world.db.tables.ad_sets!.forEach((s) => (s.budget_amount = 100));

    await updateCampaignBudget('c1', change(200));

    expect(world.adSetBudgetPence()).toBeLessThanOrEqual(20000);
  });

  it('refuses to resume when the ad set budgets do not add up to the campaign budget', async () => {
    const world = paidAdsWorld({ stages });
    world.db.tables.ad_sets!.forEach((s) => (s.budget_amount = 100));
    world.objects.ms1!.budget = 10000;
    world.objects.ms2!.budget = 10000;

    const result = await resumeCampaign('c1', terms());

    expect(result.error).toBeDefined();
    expect(world.liveOnMeta()).toEqual([]);
  });

  it('refuses a check while a budget edit is in flight', async () => {
    const world = paidAdsWorld({ campaign: { status: 'ACTIVE' } });
    let during: { error?: string } = {};
    world.hookAt(1, async () => (during = await checkCampaignOnMeta('c1')));

    await updateCampaignBudget('c1', change(60));

    expect(during.error).toBeDefined();
  });
});

describe('pause during a publish', () => {
  it('lets no second publish start while the first is still running', async () => {
    const world = paidAdsWorld({ onMeta: false });
    let second: { error?: string; success?: boolean } = {};
    let paused = false;
    // Once the Meta campaign exists: pause, then publish again, both inside the first run.
    world.hookAt(2, async () => {
      paused = Boolean((await pauseCampaign('c1')).success);
      second = await publishCampaign('c1', terms());
    });

    await publishCampaign('c1', terms());

    expect(paused).toBe(true);
    expect(second.success).toBeUndefined();
    expect(vi.mocked(marketing.createMetaCampaign)).toHaveBeenCalledTimes(1);
    expect(world.liveOnMeta()).toEqual([]);
    expect(world.row()).toMatchObject({ status: 'DRAFT', publish_started_at: null });
  });

  it('keeps saying it needs attention until the run it interrupted has ended', async () => {
    const world = paidAdsWorld({ onMeta: false });
    let seen: unknown;
    world.hookAt(2, async () => {
      await pauseCampaign('c1');
      seen = world.row()!.status;
    });

    await publishCampaign('c1', terms());

    expect(seen).toBe('NEEDS_ATTENTION');
  });
});

describe('changing dates', () => {
  it('sends the new end time when an ended campaign is extended, and leaves it paused', async () => {
    const world = paidAdsWorld({ campaign: { status: 'COMPLETED', ...PAST }, stages: [PAST_STAGE] });
    world.objects.mc!.status = 'ACTIVE';

    const result = await updateCampaignBudget('c1', change(100, '2999-02-01'));

    expect(result.success).toBe(true);
    expect(world.objects.ms1!.endTime).toContain('2999-02-02');
    expect(world.liveOnMeta()).toEqual([]);
    expect(world.row()).toMatchObject({ status: 'PAUSED', end_date: '2999-02-01' });
  });

  it('refuses a date change that reaches nothing on Meta', async () => {
    const world = paidAdsWorld({ stages: [{ phase_end: '2999-01-05' }] });

    const result = await updateCampaignBudget('c1', change(100, '2999-02-01'));

    expect(result.error).toBeDefined();
    expect(world.row()!.end_date).toBe('2999-01-10');
  });
});

describe('switching on', () => {
  it('publishes nothing when the claim is lost just before the campaign is switched on', async () => {
    const world = paidAdsWorld({ onMeta: false });
    // The last call before the campaign switch is the ad set switch.
    vi.mocked(marketing.setMetaObjectStatus).getMockImplementation();
    const original = vi.mocked(marketing.setMetaObjectStatus).getMockImplementation()!;
    vi.mocked(marketing.setMetaObjectStatus).mockImplementation(async (id, token, value) => {
      await original(id, token, value);
      if (id.startsWith('new-adset')) world.row()!.publish_started_at = null;
    });

    await publishCampaign('c1', terms());

    expect(vi.mocked(marketing.setMetaObjectStatus).mock.calls.some(([id]) => id.startsWith('new-campaign'))).toBe(false);
  });

  it('resumes nothing when the row changes just before the campaign is switched on', async () => {
    paidAdsWorld();
    const original = vi.mocked(marketing.setMetaObjectStatus).getMockImplementation()!;
    vi.mocked(marketing.setMetaObjectStatus).mockImplementation(async (id, token, value) => {
      await original(id, token, value);
      if (id === 'ms1') await pauseCampaign('c1');
    });

    await resumeCampaign('c1', terms());

    expect(vi.mocked(marketing.setMetaObjectStatus).mock.calls.some(([id]) => id === 'mc')).toBe(false);
  });

  it('does not delete while a resume is in flight', async () => {
    const world = paidAdsWorld();
    let during: unknown;
    world.hookAt(1, async () => (during = await deleteCampaign('c1')));

    await resumeCampaign('c1', terms());

    expect(during).toHaveProperty('error');
    expect(world.row()!.archived_at).toBeNull();
  });

  it('shows a removed campaign again when a stop cannot be proved', async () => {
    const world = paidAdsWorld({ onMeta: false });
    vi.mocked(marketing.setMetaObjectStatus).mockRejectedValue(new Error('rate limit'));
    vi.mocked(marketing.readMetaObjectStatus).mockImplementation(async () => {
      world.row()!.archived_at = '2999-01-01T00:00:00.000Z';
      throw new Error('rate limit');
    });

    await publishCampaign('c1', terms());

    expect(world.row()).toMatchObject({ status: 'NEEDS_ATTENTION', archived_at: null });
  });
});

describe('spend after the end date', () => {
  it('marks the campaign as needing attention, and it counts as able to spend', async () => {
    const world = paidAdsWorld({ campaign: { status: 'ACTIVE', ...PAST }, stages: [PAST_STAGE] });
    const original = vi.mocked(marketing.fetchMetaObjectInsights).getMockImplementation()!;
    vi.mocked(marketing.fetchMetaObjectInsights).mockImplementation(async (...args) => ({
      ...(await original(...args)), spend: 5,
    }));

    await syncCampaignPerformance('c1');

    expect(world.row()).toMatchObject({ status: 'NEEDS_ATTENTION', publish_error: expect.stringContaining('end date') });
    await expect(countCampaignsThatCanSpend(world.db.client as never, 'brand-1')).resolves.toBe(1);
  });
});

describe('a publish in progress', () => {
  it('counts as able to spend, whatever the row says', async () => {
    const world = paidAdsWorld({ onMeta: false, campaign: { publish_started_at: new Date().toISOString() } });

    await expect(countCampaignsThatCanSpend(world.db.client as never, 'brand-1')).resolves.toBe(1);
  });
});

describe('a daily budget with a finished stage', () => {
  it('can be changed and then resumed', async () => {
    const world = paidAdsWorld({
      campaign: { budget_type: 'DAILY', budget_amount: 10, start_date: '2020-01-01' },
      stages: [{ phase_start: '2020-01-01', phase_end: '2020-01-10' }, { phase_start: '2999-01-05', phase_end: '2999-01-10' }],
    });
    world.db.tables.ad_sets!.forEach((set) => (set.budget_amount = 10));
    world.objects.ms1!.budget = 1000;
    world.objects.ms2!.budget = 1000;

    await expect(updateCampaignBudget('c1', change(8))).resolves.toEqual({ success: true });
    const result = await resumeCampaign('c1', { ...terms(8, '2020-01-01'), budgetType: 'DAILY' });

    expect(result).toEqual({ success: true });
  });
});

describe('a campaign that has run', () => {
  const ran = { status: 'NEEDS_ATTENTION', metrics_impressions: 500, metrics_spend: 12 };

  it('never goes back to draft, even with a missing Meta ad id', async () => {
    const world = paidAdsWorld({ campaign: ran, ad: { meta_ad_id: null, status: 'DRAFT' } });

    await pauseCampaign('c1');

    expect(world.row()!.status).toBe('PAUSED');
  });

  it('keeps a paused replacement ad off when publishing', async () => {
    const world = paidAdsWorld({ onMeta: false, campaign: {} });
    world.db.tables.ads!.push({ ...world.db.tables.ads![0]!, id: 'a2', status: 'PAUSED', meta_ad_id: 'replacement' });
    world.objects.replacement = { type: 'ad', status: 'PAUSED', budget: null, endTime: null };

    await publishCampaign('c1', terms());

    expect(world.objects.replacement.status).toBe('PAUSED');
  });
});

describe('confirming the spend', () => {
  it('compares the confirmation with the row the claim returned', async () => {
    const world = paidAdsWorld({ onMeta: false });
    // Another tab saves a new budget just before the claim is taken.
    const from = world.db.client.from;
    world.db.client.from = (table: string) => {
      const builder = from(table) as Record<string, (value: Record<string, unknown>) => unknown>;
      const update = builder.update!;
      builder.update = (value) => {
        if (value.publish_started_at) world.row()!.budget_amount = 500;
        return update(value);
      };
      return builder;
    };

    const result = await publishCampaign('c1', terms());

    expect(result.error).toContain('confirmed');
    expect(vi.mocked(marketing.createMetaCampaign)).not.toHaveBeenCalled();
  });

  it('does not rewrite the status when editing a draft', async () => {
    const world = paidAdsWorld({ onMeta: false });

    await updateCampaignBudget('c1', change(60));

    const statusWrites = world.db.writes.filter((w) => w.table === 'meta_campaigns' && 'status' in w.payload);
    expect(statusWrites).toEqual([]);
  });
});

describe('checking a campaign whose budget on Meta differs', () => {
  it('keeps saying it needs attention, and why', async () => {
    const world = paidAdsWorld({ campaign: { status: 'NEEDS_ATTENTION' } });
    world.objects.mc!.status = 'ACTIVE';
    world.objects.ms1!.budget = 20000;

    const result = await checkCampaignOnMeta('c1');

    expect(result.error).toContain('different budget');
    expect(world.row()!.status).toBe('NEEDS_ATTENTION');
    expect(world.row()!.publish_error).toContain('different budget');
  });
});

describe('pausing when the run to stop has changed', () => {
  // One fixed start, so two stamps with different offsets are never the same moment.
  const base = Math.floor(Date.now() / 2) * 2;
  const stamp = (offset: number) => new Date(base - offset * 2).toISOString();

  /** Another run takes over just before a cancel is written, `times` times. */
  function takeOver(world: ReturnType<typeof paidAdsWorld>, times: number) {
    const from = world.db.client.from;
    let taken = 0;
    world.db.client.from = (table: string) => {
      const builder = from(table) as Record<string, (value: Record<string, unknown>) => unknown>;
      const update = builder.update!;
      builder.update = (value) => {
        if (typeof value.publish_started_at === 'string' && taken < times) {
          world.row()!.publish_started_at = stamp(++taken);
        }
        return update(value);
      };
      return builder;
    };
  }
  const cancelled = (value: unknown) => new Date(value as string).getTime() % 2 === 1;

  it('cancels the run that holds the claim now', async () => {
    const world = paidAdsWorld({ campaign: { status: 'DRAFT', publish_started_at: stamp(0) } });
    takeOver(world, 1);

    await pauseCampaign('c1');

    expect(cancelled(world.row()!.publish_started_at)).toBe(true);
  });

  it('never says paused when the cancel cannot be confirmed', async () => {
    const world = paidAdsWorld({ campaign: { status: 'ACTIVE', publish_started_at: stamp(0) } });
    takeOver(world, 99);

    const result = await pauseCampaign('c1');

    expect(result.error).toContain('could not be confirmed');
    expect(world.row()!.status).toBe('NEEDS_ATTENTION');
  });

  it('says the same when a run starts during the pause and cannot be cancelled', async () => {
    const world = paidAdsWorld({ campaign: { status: 'ACTIVE' } });
    takeOver(world, 99);
    world.hookAt(0, async () => void (world.row()!.publish_started_at = stamp(0)));

    const result = await pauseCampaign('c1');

    expect(result.error).toContain('could not be confirmed');
    expect(world.row()!.status).toBe('NEEDS_ATTENTION');
  });
});
