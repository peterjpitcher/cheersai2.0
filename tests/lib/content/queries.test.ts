import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: vi.fn(),
}));

import { createServerSupabaseClient } from '@/lib/supabase/server';
import {
  getContentByAccount,
  getContentById,
  getContentForCalendar,
} from '@/lib/content/queries';
import { getDisplayTitle } from '@/lib/content/display-helpers';

function makeContentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'content-1',
    account_id: 'account-1',
    content_type: 'event',
    status: 'scheduled',
    title: null,
    body_draft: null,
    campaign_name: 'Campaign',
    scheduled_at: '2026-06-11T19:00:00.000Z',
    event_date: null,
    event_end_date: null,
    coupon_code: null,
    recurring_day_of_week: null,
    auto_confirm: false,
    ai_generation_params: null,
    placement: 'feed',
    platform: 'facebook',
    created_at: '2026-05-01T10:00:00.000Z',
    updated_at: '2026-05-01T10:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

function createQueryMock(result: { data: unknown; error: unknown }) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const chain: Record<string, unknown> = {};

  for (const method of ['from', 'select', 'eq', 'is', 'order', 'range', 'in', 'or']) {
    chain[method] = vi.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    });
  }

  chain.single = vi.fn(() => {
    calls.push({ method: 'single', args: [] });
    return Promise.resolve(result);
  });

  chain.then = vi.fn((resolve, reject) => Promise.resolve(result).then(resolve, reject));

  return {
    client: {
      from: chain.from,
    },
    calls,
  };
}

describe('content queries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not return soft-deleted rows when fetching by id', async () => {
    const query = createQueryMock({ data: makeContentRow(), error: null });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    await getContentById('content-1', 'account-1');

    expect(query.calls).toContainEqual({ method: 'is', args: ['deleted_at', null] });
    expect(query.calls).toContainEqual({ method: 'eq', args: ['account_id', 'account-1'] });
  });

  it('does not return soft-deleted rows when fetching account content', async () => {
    const query = createQueryMock({ data: [makeContentRow()], error: null });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    await getContentByAccount('account-1', { status: ['scheduled', 'draft'] });

    expect(query.calls).toContainEqual({ method: 'is', args: ['deleted_at', null] });
    expect(query.calls).toContainEqual({ method: 'eq', args: ['account_id', 'account-1'] });
    expect(query.calls).toContainEqual({ method: 'in', args: ['status', ['scheduled', 'draft']] });
  });

  it('never queries when the brand was not resolved (blank account id)', async () => {
    // account_id=eq. is a Postgres 22P02 error; a blank id must not reach it.
    await expect(getContentById('content-1', '')).resolves.toBeNull();
    await expect(getContentByAccount('', { status: ['scheduled'] })).resolves.toEqual([]);
    await expect(
      getContentForCalendar('', '2026-06-01T00:00:00.000Z', '2026-06-30T23:59:59.999Z'),
    ).resolves.toEqual([]);

    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });

  it('does not return soft-deleted rows in the planner calendar range', async () => {
    const query = createQueryMock({ data: [makeContentRow()], error: null });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    await getContentForCalendar('account-1', '2026-06-01T00:00:00.000Z', '2026-06-30T23:59:59.999Z');

    expect(query.calls).toContainEqual({ method: 'is', args: ['deleted_at', null] });
    expect(query.calls).toContainEqual({ method: 'eq', args: ['account_id', 'account-1'] });
  });

  it('finds calendar posts by the time they will go out, not the old one', async () => {
    const query = createQueryMock({ data: [], error: null });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);
    const start = '2026-06-01T00:00:00.000Z';
    const end = '2026-06-30T23:59:59.999Z';

    await getContentForCalendar('account-1', start, end);

    expect(query.calls).toContainEqual({
      method: 'or',
      args: [
        `and(scheduled_for.gte.${start},scheduled_for.lte.${end}),` +
        `and(scheduled_for.is.null,scheduled_at.gte.${start},scheduled_at.lte.${end})`,
      ],
    });
  });

  it('shows a moved post at its new time and keeps the calendar in time order', async () => {
    const query = createQueryMock({
      data: [
        makeContentRow({ id: 'moved', scheduled_for: '2026-12-24T07:00:00.000Z', scheduled_at: '2026-12-24T11:00:00.000Z' }),
        makeContentRow({ id: 'later', scheduled_for: '2026-12-24T12:00:00.000Z', scheduled_at: '2026-12-24T12:00:00.000Z' }),
        makeContentRow({ id: 'bridge-only', scheduled_for: null, scheduled_at: '2026-12-24T09:00:00.000Z' }),
      ],
      error: null,
    });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    const items = await getContentForCalendar('account-1', '2026-12-21T00:00:00.000Z', '2026-12-31T23:59:59.999Z');

    expect(items.map((item) => [item.id, item.scheduledAt?.toISOString()])).toEqual([
      ['moved', '2026-12-24T07:00:00.000Z'],
      ['bridge-only', '2026-12-24T09:00:00.000Z'],
      ['later', '2026-12-24T12:00:00.000Z'],
    ]);
  });

  it.each([
    ['linkedin', 'linkedin'],
    ['pinterest', 'pinterest'],
    ['gbp', null],
  ])('reads a %s row as platform %s', async (stored, expected) => {
    const query = createQueryMock({ data: makeContentRow({ platform: stored }), error: null });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    const item = await getContentById('content-1', 'account-1');

    expect(item?.platform).toBe(expected);
  });

  it('names wizard posts from the campaign and the first line of the caption', async () => {
    const wizard = { campaign_name: undefined, platform: 'facebook' };
    const query = createQueryMock({
      data: [
        makeContentRow({ ...wizard, id: 'a', campaigns: { name: 'Quiz Night' }, content_variants: { body: 'Bring a team\nBook now' } }),
        makeContentRow({ ...wizard, id: 'b', campaigns: null, content_variants: [{ body: '\n\nSunday roast is back' }] }),
        makeContentRow({ ...wizard, id: 'c', placement: 'story', campaigns: null, content_variants: null }),
      ],
      error: null,
    });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    const items = await getContentForCalendar('account-1', '2026-06-01', '2026-06-30');

    expect(query.calls.find((call) => call.method === 'select')?.args[0]).toContain('campaigns(name), content_variants(body)');
    expect(items.map(getDisplayTitle)).toEqual(['Quiz Night', 'Sunday roast is back', 'Story']);
    expect(items[0]?.preview).toBe('Bring a team');
  });

  it('throws when posts cannot be read, rather than returning none', async () => {
    const query = createQueryMock({ data: null, error: { message: 'connection lost' } });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    await expect(getContentForCalendar('account-1', '2026-06-01', '2026-06-30')).rejects.toThrow('connection lost');
    await expect(getContentByAccount('account-1')).rejects.toThrow('connection lost');
  });
});

describe('the calendar and unfinished drafts', () => {
  it('leaves out drafts that have no platform', async () => {
    const query = createQueryMock({ data: [], error: null });
    vi.mocked(createServerSupabaseClient).mockResolvedValue(query.client as never);

    await getContentForCalendar('account-1', '2026-06-01', '2026-06-30');

    expect(query.calls).toContainEqual({ method: 'or', args: ['status.neq.draft,platform.not.is.null'] });
  });
});
