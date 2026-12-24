import './paid-ads-mocks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resumeCampaign } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import { syncCampaignPerformance } from '@/app/(app)/campaigns/[id]/actions';
import { getCampaignDashboard, getCampaignWithTree } from '@/app/(app)/campaigns/actions';
import { fetchFoodBookingInsights } from '@/lib/campaigns/food-booking-insights';
import { stopOnMeta } from '@/lib/campaigns/meta-state';
import {
  buildBlendedBookingSignals,
  recommendationKey,
  type BookingConversionEventForOptimisation,
  type OptimisationCampaignRow,
} from '@/lib/campaigns/optimisation';
import { syncMetaCampaignPerformance } from '@/lib/campaigns/performance-sync';
import { mustWrite } from '@/lib/campaigns/writes';
import * as marketing from '@/lib/meta/marketing';

import { paidAdsWorld } from '../../helpers/paid-ads-world';

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('when the bookings cannot be read', () => {
  it('still shows the campaign page, on Meta’s own figures', async () => {
    const world = paidAdsWorld({});
    Object.assign(world.row()!, { metrics_conversions: 2, metrics_spend: 20 });
    world.db.fail({ table: 'booking_conversion_events', operation: 'select', times: 9 });

    const campaign = await getCampaignWithTree('c1');

    expect(campaign?.performance).toMatchObject({ conversions: 2, bookingsUnavailable: true });
    expect(campaign?.performance.firstPartyBookings).toBeUndefined();
  });

  it('still shows the list, and says so', async () => {
    const world = paidAdsWorld({});
    Object.assign(world.row()!, { metrics_spend: 20 });
    world.db.fail({ table: 'booking_conversion_events', operation: 'select', times: 9 });

    const dashboard = await getCampaignDashboard();

    expect(dashboard.campaigns).toHaveLength(1);
    expect(dashboard.totals.bookingsUnavailable).toBe(true);
    expect(dashboard.notices?.join(' ')).toContain('Bookings could not be loaded');
    expect(dashboard.campaigns[0]!.performance.firstPartyBookings).toBeUndefined();
    expect(dashboard.attentionItems.map((item) => item.title)).not.toContain('Spend with no bookings');
  });
});

describe('which bookings are counted', () => {
  const row = (over: Partial<OptimisationCampaignRow> = {}) => ({
    id: 'c1',
    account_id: 'a',
    meta_campaign_id: 'm1',
    name: 'Quiz',
    start_date: '2026-07-01',
    end_date: '2026-07-31',
    source_type: 'management_event',
    source_id: 'e1',
    destination_url: 'https://example.com/q',
    ad_sets: [],
    ...over,
  }) as OptimisationCampaignRow;
  const booking = {
    booking_id: 'b1',
    booking_type: 'event',
    event_id: 'e1',
    occurred_at: '2026-07-05T12:00:00.000Z',
    value: 10,
  } as BookingConversionEventForOptimisation;

  it('counts one booking once when both sources report it', () => {
    expect(buildBlendedBookingSignals([row()], [booking, { ...booking, value: null }]).get('c1')!.firstPartyBookings).toBe(1);
  });

  it('gives nothing to a campaign that was never on Meta', () => {
    const signals = buildBlendedBookingSignals([row({ id: 'a-draft', meta_campaign_id: null }), row()], [booking]);
    expect(signals.get('a-draft')?.firstPartyBookings ?? 0).toBe(0);
    expect(signals.get('c1')!.firstPartyBookings).toBe(1);
  });

  it('asks for the Meta campaign id, which attribution needs', async () => {
    const world = paidAdsWorld({});
    const asked: string[] = [];
    const from = world.db.client.from;
    vi.spyOn(world.db.client, 'from').mockImplementation((table: string) => {
      const builder = from(table) as Record<string, (...args: unknown[]) => unknown>;
      if (table !== 'meta_campaigns') return builder;
      const select = builder.select!;
      builder.select = (...args) => (asked.push(String(args[0])), select(...args));
      return builder;
    });

    await getCampaignWithTree('c1');

    expect(asked.filter((columns) => columns.includes('source_snapshot')).every((columns) => columns.includes('meta_campaign_id'))).toBe(true);
  });

  it('leaves a food campaign that was never on Meta out of the cost per booking', async () => {
    const food = (metaCampaignId: string | null, startDate: string, spend: number) => ({
      metaCampaignId,
      campaignKind: 'food_booking',
      startDate,
      endDate: null,
      adSets: [{ serviceKey: 'sunday_roast', performance: { spend }, ads: [] }],
    });
    const world = paidAdsWorld({});
    world.db.tables.booking_conversion_events = ['2026-07-02', '2026-07-20'].map((date, index) => ({
      id: `e${index}`, account_id: 'brand-1', booking_id: `b${index}`, booking_type: 'table', occurred_at: `${date}T12:00:00.000Z`,
    }));

    const insights = await fetchFoodBookingInsights(
      'brand-1',
      [food(null, '2026-07-01', 0), food('mc', '2026-07-10', 30)] as never,
      { supabase: world.db.client as never, now: new Date('2026-07-30T12:00:00Z') },
    );

    expect(insights.costPerTableBooking).toBe(30);
  });

  it('knows a copy rewrite again when only its figures have changed', () => {
    const key = (reason: string) => recommendationKey({ campaignId: 'c', adId: 'a', actionType: 'copy_rewrite', reason });
    expect(key('Rewrite recommended: weak CTR.')).toBe(
      key('Rewrite recommended: the campaign has enough traffic but no tracked bookings, so test clearer booking intent.'),
    );
    expect(key('Rewrite recommended: CTA is not BOOK_NOW, weak CTR.')).toBe(key('Rewrite recommended: CTA is not BOOK_NOW.'));
    expect(key('Rewrite recommended: CTA is not BOOK_NOW.')).not.toBe(key('Rewrite recommended: raw URL in ad copy.'));
  });
});

describe('what an owner reads when something fails', () => {
  it('gives plain words when the campaign cannot be read', async () => {
    const world = paidAdsWorld({});
    world.db.fail({ table: 'meta_campaigns', operation: 'update', times: 9 });

    const result = await resumeCampaign('c1', { budgetType: 'LIFETIME', budgetAmount: 100, startDate: '2999-01-01', endDate: '2999-01-10' });

    expect(JSON.stringify(result)).not.toContain('connection reset');
  });

  it('keeps database text out of a failed write', async () => {
    await expect(
      mustWrite(Promise.resolve({ data: null, error: { message: 'duplicate key value' } }), 'the pause'),
    ).rejects.toMatchObject({ name: 'OwnerError', message: 'Could not save the pause.' });
  });

  it('keeps Meta’s technical text out of the reason a stop was not proved', async () => {
    vi.mocked(marketing.pauseMetaObject).mockRejectedValue(new Error('(#100) Invalid parameter x_y'));
    vi.mocked(marketing.readMetaObjectStatus).mockResolvedValue({ status: 'ACTIVE' } as never);

    const result = await stopOnMeta('m', 'token', 'act');

    expect(result).toEqual({ stopped: false, reason: 'Meta did not accept the pause.' });
  });

  it('shows the owner that the sign-in has expired when they press Sync', async () => {
    const world = paidAdsWorld({});
    world.db.tables.meta_ad_accounts!.forEach((account) => (account.token_expires_at = '2020-01-01T00:00:00Z'));

    await expect(syncCampaignPerformance('c1')).resolves.toMatchObject({ error: expect.stringContaining('expired') });
  });

  it('passes an expired sign-in on to the owner', async () => {
    const world = paidAdsWorld({});
    world.db.tables.meta_ad_accounts!.forEach((account) => (account.token_expires_at = '2020-01-01T00:00:00Z'));

    await expect(
      syncMetaCampaignPerformance('c1', { accountId: String(world.row()!.account_id), supabase: world.db.client as never }),
    ).rejects.toMatchObject({ name: 'OwnerError', message: expect.stringContaining('expired') });
  });
});
