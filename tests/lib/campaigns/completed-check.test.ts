import './paid-ads-mocks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/api/cron/sync-meta-campaigns/route';
import * as marketing from '@/lib/meta/marketing';

import { paidAdsWorld } from '../../helpers/paid-ads-world';

vi.mock('@/lib/security/cron-auth', () => ({ verifyCronAuth: () => ({ authorised: true }) }));

const DAY = 24 * 60 * 60 * 1000;

function completed(daysSinceSync = 2) {
  const world = paidAdsWorld({
    campaign: {
      status: 'COMPLETED', start_date: '2020-01-01', end_date: '2020-01-10',
      last_synced_at: new Date(Date.now() - daysSinceSync * DAY).toISOString(),
    },
    stages: [{ phase_start: '2020-01-01', phase_end: '2020-01-10' }],
  });
  world.db.tables.meta_ad_accounts![0]!.setup_complete = true;
  world.objects.mc!.status = 'ACTIVE';
  return world;
}

function meta(spend: number, status = 'ACTIVE') {
  vi.mocked(marketing.fetchMetaObjectInsights).mockResolvedValue({ spend, status } as never);
}

const run = async () => (await GET(new Request('https://example.test/api/cron/sync-meta-campaigns'))).json();

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('looking again at a completed campaign', () => {
  it('needs attention when Meta has it on and it has spent since completing', async () => {
    const world = completed();
    meta(5);

    await run();

    expect(world.row()!.status).toBe('NEEDS_ATTENTION');
    expect(world.row()!.publish_error).toContain('Pause campaign');
  });

  it('counts an ad running with issues as on', async () => {
    const world = completed();
    meta(5, 'WITH_ISSUES');

    await run();

    expect(world.row()!.status).toBe('NEEDS_ATTENTION');
  });

  it('needs attention when Meta has it on with an end date still to come', async () => {
    const world = completed();
    world.objects.ms1!.endTime = '2999-01-01T00:00:00+0000';
    meta(0);

    await run();

    expect(world.row()!.status).toBe('NEEDS_ATTENTION');
  });

  it.each([
    ['on but ended and not spending', 0, 'ACTIVE'],
    ['off', 5, 'PAUSED'],
  ])('leaves it completed when Meta has it %s', async (_case, spend, status) => {
    const world = completed();
    meta(spend, status);

    await run();

    expect(world.row()!.status).toBe('COMPLETED');
  });

  it('does not ask Meta about one completed more than 90 days ago', async () => {
    const world = completed(91);
    meta(5);

    await run();

    expect(marketing.fetchMetaObjectInsights).not.toHaveBeenCalled();
    expect(world.row()!.status).toBe('COMPLETED');
  });

  it('only reads from Meta', async () => {
    completed();
    meta(5);

    await run();

    expect(marketing.setMetaObjectStatus).not.toHaveBeenCalled();
    expect(marketing.pauseMetaObject).not.toHaveBeenCalled();
    expect(marketing.updateMetaBudget).not.toHaveBeenCalled();
  });

  it('reports the campaign when Meta cannot be read', async () => {
    completed();
    vi.mocked(marketing.fetchMetaObjectInsights).mockRejectedValue(new Error('timeout'));

    await expect(run()).resolves.toMatchObject({ failedCampaignIds: ['c1'] });
  });
});
