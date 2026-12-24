/**
 * Every pair of owner actions that can overlap. The second is run just before each Meta call
 * the first makes, in turn. Afterwards: if Meta has the campaign on, the row says Active or
 * Needs attention and is not hidden, and Meta never holds more than was confirmed.
 */
import './paid-ads-mocks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pauseCampaign, publishCampaign, syncCampaignPerformance } from '@/app/(app)/campaigns/[id]/actions';
import { checkCampaignOnMeta, resumeCampaign, updateCampaignBudget } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import { deleteCampaign } from '@/app/(app)/campaigns/actions';

import { paidAdsWorld, type WorldOptions } from '../../helpers/paid-ads-world';

type World = ReturnType<typeof paidAdsWorld>;

/** What the screen would send: the figures on the row at the moment of the press. */
const shown = (world: World) => ({
  budgetType: 'LIFETIME',
  budgetAmount: Number(world.row()?.budget_amount),
  startDate: String(world.row()?.start_date),
  endDate: world.row()?.end_date as string,
});

type Run = (world: World) => Promise<unknown>;

const publish: Run = (world) => publishCampaign('c1', shown(world));
const pause: Run = () => pauseCampaign('c1');
const resume: Run = (world) => resumeCampaign('c1', shown(world));
const edit: Run = () => updateCampaignBudget('c1', { budgetAmount: 60, endDate: '2999-01-10' });
const remove: Run = () => deleteCampaign('c1');
const check: Run = () => checkCampaignOnMeta('c1');
const sync: Run = () => syncCampaignPerformance('c1');

const SECONDS: Record<string, Run> = { publish, pause, resume, edit, delete: remove, check, sync };

/** Each first action from its usual state, then from states where more second actions are allowed. */
const DRAFT_ON_META: WorldOptions = { campaign: { status: 'DRAFT' } };
const FIRSTS: Record<string, { start: WorldOptions; run: Run }> = {
  publish: { start: { onMeta: false }, run: publish },
  'publish of a half published draft': { start: DRAFT_ON_META, run: publish },
  pause: { start: { campaign: { status: 'ACTIVE' } }, run: pause },
  'pause of a half published draft': { start: DRAFT_ON_META, run: pause },
  'pause of a paused campaign': { start: {}, run: pause },
  resume: { start: {}, run: resume },
  edit: { start: { campaign: { status: 'ACTIVE' } }, run: edit },
  'edit of a paused campaign': { start: {}, run: edit },
  delete: { start: { campaign: { status: 'ACTIVE' } }, run: remove },
  'delete of a half published draft': { start: DRAFT_ON_META, run: remove },
  'delete of a paused campaign': { start: {}, run: remove },
  check: { start: { campaign: { status: 'NEEDS_ATTENTION' } }, run: check },
  'check of a half published draft': { start: DRAFT_ON_META, run: check },
  sync: { start: { campaign: { status: 'ACTIVE' } }, run: sync },
  'sync of a paused campaign': { start: {}, run: sync },
};

beforeEach(() => {
  vi.resetAllMocks();
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});

function broken(world: World): string | null {
  const row = world.row();
  const live = world.liveOnMeta();
  if (live.length > 1) return `two campaigns are on at Meta: ${live.join(', ')}`;
  if (live.length === 0) return null;
  if (!row) return 'on at Meta with no row';
  if (row.archived_at) return 'on at Meta but removed here';
  if (row.meta_campaign_id !== live[0]) return 'on at Meta under an id the row does not hold';
  if (!['ACTIVE', 'NEEDS_ATTENTION'].includes(row.status as string)) return `on at Meta but shown as ${row.status}`;
  if (world.adSetBudgetPence() > Math.round(Number(row.budget_amount) * 100)) return 'Meta holds more than the campaign budget';
  return null;
}

describe.each(Object.keys(FIRSTS))('%s', (first) => {
  it.each(Object.keys(SECONDS))('overlapped by %s', async (second) => {
    const failures: string[] = [];
    const outcomes = new Set<string>();

    // How many Meta calls the first action makes on its own.
    const alone = paidAdsWorld(FIRSTS[first]!.start);
    await FIRSTS[first]!.run(alone);
    const points = alone.calls.length;
    expect(points).toBeGreaterThan(0);

    for (let at = 0; at < points; at++) {
      const world = paidAdsWorld(FIRSTS[first]!.start);
      let inner = { error: undefined as string | undefined };
      world.hookAt(at, async () => (inner = (await SECONDS[second]!(world)) as typeof inner));
      await FIRSTS[first]!.run(world);
      const problem = broken(world);
      const row = world.row();
      const shownAs = !row ? 'deleted' : row.archived_at ? 'removed' : row.status;
      outcomes.add(`second ${inner?.error ? 'refused' : 'ran'}, shown ${shownAs}, Meta ${world.liveOnMeta().length ? 'on' : 'off'}`);
      if (problem) failures.push(`before "${alone.calls[at]}": ${problem}`);
    }

    expect(failures).toEqual([]);
    // Pinned: every way this pair can end.
    expect([...outcomes].sort()).toMatchSnapshot();
  });
});
