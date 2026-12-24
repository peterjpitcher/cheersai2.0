import { afterEach, describe, expect, it, vi } from 'vitest';

import { readCapped } from '@/lib/analytics/read-capped';
import { formatSyncedAt, metaStatusLabel } from '@/lib/campaigns/display';
import { insightsDateRange, isInCampaignWindow, linkCpc, linkCtr } from '@/lib/campaigns/figures';
import { fetchMetaObjectInsights } from '@/lib/meta/marketing';

const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

afterEach(() => vi.restoreAllMocks());

describe('figures read from Meta insights', () => {
  // The shape Meta documents for insights: one purchase arrives under several action types.
  const insights = {
    data: [
      {
        spend: '30.00',
        impressions: '2000',
        reach: '1500',
        inline_link_clicks: '40',
        actions: [
          { action_type: 'purchase', value: '3' },
          { action_type: 'omni_purchase', value: '3' },
          { action_type: 'offsite_conversion.fb_pixel_purchase', value: '3' },
          { action_type: 'link_click', value: '40' },
        ],
        cost_per_action_type: [
          { action_type: 'purchase', value: '10' },
          { action_type: 'offsite_conversion.fb_pixel_purchase', value: '10' },
        ],
      },
    ],
  };

  it('counts one booking once, and works out CTR and CPC on link clicks', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(json(insights)).mockResolvedValueOnce(json({ status: 'ACTIVE' }));

    const result = await fetchMetaObjectInsights('object', 'token', { since: '2026-07-01', until: '2026-07-10' });

    expect(result).toMatchObject({ conversions: 3, costPerConversion: 10, clicks: 40 });
    expect(result.ctr).toBeCloseTo(linkCtr(40, 2000));
    expect(result.cpc).toBeCloseTo(linkCpc(30, 40));
  });

  it('counts no link clicks when Meta returns none, not all clicks', async () => {
    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ spend: '5', impressions: '100', clicks: '9' }] }))
      .mockResolvedValueOnce(json({ status: 'ACTIVE' }));

    const result = await fetchMetaObjectInsights('object', 'token', { since: '2026-07-01', until: '2026-07-10' });

    expect(result).toMatchObject({ clicks: 0, ctr: 0, cpc: 0 });
  });
});

describe('the window a campaign’s bookings are counted in', () => {
  const campaign = { startDate: '2026-07-01', endDate: '2026-07-10', lastSyncedAt: null };

  it('runs from the start of the first UK day to the end of the last', () => {
    expect(isInCampaignWindow('2026-06-30T23:30:00.000Z', campaign)).toBe(true);
    expect(isInCampaignWindow('2026-06-30T22:30:00.000Z', campaign)).toBe(false);
    expect(isInCampaignWindow('2026-07-10T22:30:00.000Z', campaign)).toBe(true);
    expect(isInCampaignWindow('2026-07-10T23:30:00.000Z', campaign)).toBe(false);
  });

  it('stops where the spend figures stop: the last sync', () => {
    const synced = { ...campaign, lastSyncedAt: new Date('2026-07-05T09:00:00.000Z') };
    expect(isInCampaignWindow('2026-07-05T08:00:00.000Z', synced)).toBe(true);
    expect(isInCampaignWindow('2026-07-05T10:00:00.000Z', synced)).toBe(false);
  });

  it('asks Meta for UK days', () => {
    expect(insightsDateRange('2026-07-01', null, new Date('2026-07-05T23:30:00.000Z'))).toEqual({
      since: '2026-07-01',
      until: '2026-07-06',
    });
  });
});

describe('campaign screen wording', () => {
  it('shows UK time in summer, whatever the server’s zone', () => {
    expect(formatSyncedAt(new Date('2026-07-01T11:00:00.000Z'))).toContain('12:00');
    expect(formatSyncedAt(null)).toBe('Never');
  });

  it('words Meta’s codes', () => {
    expect(metaStatusLabel('CAMPAIGN_PAUSED')).toBe('Campaign paused');
  });
});

describe('a capped read', () => {
  const rows = Array.from({ length: 12 }, (_, id) => ({ id }));
  const page = async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null });

  it('says when rows were left out', async () => {
    await expect(readCapped(10, page, 'rows')).resolves.toMatchObject({ truncated: true, rows: { length: 10 } });
    await expect(readCapped(12, page, 'rows')).resolves.toMatchObject({ truncated: false, rows: { length: 12 } });
  });

  it('throws when a page fails', async () => {
    await expect(readCapped(10, async () => ({ data: null, error: { message: 'down' } }), 'rows')).rejects.toThrow('Could not read rows');
  });
});
