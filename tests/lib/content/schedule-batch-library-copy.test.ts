import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleContentBatch } from '@/lib/content/schedule-batch';

const enqueueAndDispatch = vi.fn();
vi.mock('@/lib/publishing/queue', () => ({
  enqueueAndDispatch: (...args: unknown[]) => enqueueAndDispatch(...args),
}));

const copies = vi.hoisted(() => ({ ensure: vi.fn(), service: {} }));
vi.mock('@/lib/library/library-copies', () => ({ ensureLibraryCopies: copies.ensure }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => copies.service }));

type Row = Record<string, unknown>;

/** Applies eq/in filters to fixed rows; records inserts, upserts and deletes. */
function fakeDb(rows: Record<string, Row[]>, { failUpsert = false } = {}) {
  const writes: Array<{ table: string; op: string; payload?: unknown; ids?: unknown[] }> = [];
  let nextId = 1;
  const stored: Record<string, Row[]> = {};
  const from = (table: string) => {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Row[] = [];
    let ids: unknown[] = [];
    const filters: Array<(row: Row) => boolean> = [];
    const result = (): { data: unknown; error: unknown } => {
      if (op === 'insert') {
        const inserted = payload.map((row) => ({ id: `${table}-${nextId++}`, ...row }));
        writes.push({ table, op, payload });
        stored[table] = [...(stored[table] ?? []), ...inserted];
        return { data: inserted, error: null };
      }
      if (op === 'delete') {
        writes.push({ table, op, ids });
        return { data: null, error: null };
      }
      const matching = [...(rows[table] ?? []), ...(stored[table] ?? [])].filter((row) => filters.every((filter) => filter(row)));
      if (op === 'update') {
        writes.push({ table, op, payload });
        for (const row of matching) Object.assign(row, payload[0]);
      }
      return { data: matching, error: null };
    };
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return builder;
      },
      in: (column: string, list: unknown[]) => {
        ids = list;
        filters.push((row) => list.includes(row[column]));
        return builder;
      },
      returns: () => builder,
      insert: (next: Row | Row[]) => {
        op = 'insert';
        payload = Array.isArray(next) ? next : [next];
        return builder;
      },
      update: (next: Row) => {
        op = 'update';
        payload = [next];
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      upsert: (next: Row[]) => {
        writes.push({ table, op: 'upsert', payload: next });
        return Promise.resolve({ error: failUpsert ? { message: 'variant write failed' } : null });
      },
      maybeSingle: async () => {
        const { data } = result();
        return { data: Array.isArray(data) ? data[0] ?? null : data, error: null };
      },
      single: async () => {
        const { data } = result();
        return { data: Array.isArray(data) ? data[0] ?? null : data, error: null };
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve),
    };
    return builder;
  };
  return { db: { from } as unknown as SupabaseClient, writes };
}

const eventBrief = {
  title: 'Snowball Showdown',
  eventName: 'Snowball Showdown',
  platforms: ['facebook', 'instagram'],
  eventDate: '2026-11-18',
  eventTime: '19:00',
  placements: ['feed', 'story'],
};

const slot = {
  slotKey: 'calendar:2026-11-10',
  scheduledAt: '2026-11-10T11:00:00.000Z',
  label: 'Fresh angle',
  copy: { facebook: { body: 'Cash bingo on Wednesday 18th November.' }, instagram: { body: 'Cash bingo, Wednesday 18th November.' } },
  mediaIds: ['art-1'],
};

/** Facebook and Instagram connected and working, so a batch gets past the connection check. */
const connected = ['facebook', 'instagram'].map((provider) => ({
  id: `conn-${provider}`,
  account_id: 'acc-1',
  provider,
  status: 'active',
  access_token: 'token',
  token_expires_at: null,
  expires_at: null,
  metadata: { pageId: '1', igBusinessId: '2' },
}));

const library = {
  social_connections: connected,
  media_assets: [{ id: 'art-1', account_id: 'acc-1', media_type: 'image', derived_variants: { story: 'derived/art-1/story.jpg' } }],
  campaigns: [
    { id: 'camp-own', account_id: 'acc-1', campaign_type: 'event' },
    { id: 'camp-weekly', account_id: 'acc-1', campaign_type: 'weekly' },
    { id: 'camp-other', account_id: 'acc-2', campaign_type: 'event' },
  ],
};

beforeEach(() => {
  // The batch refuses times that have passed, so the clock is set before the slots used here.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-01T09:00:00Z'));
  enqueueAndDispatch.mockReset();
  enqueueAndDispatch.mockResolvedValue(undefined);
});

const run = () => {
  const { db, writes } = fakeDb(library);
  return scheduleContentBatch(db, 'acc-1', {
    contentType: 'event',
    brief: eventBrief,
    selectedMediaIds: [],
    slotCopies: [slot],
    platforms: ['facebook'],
    mode: 'schedule',
    existingCampaignId: 'camp-own',
  }).then((result) => ({ result, writes }));
};

describe('attaching any picture to a new batch', () => {
  it('gives the pictures a library copy before attaching them', async () => {
    let attachedBeforeCopy: boolean | undefined;
    const { db, writes } = fakeDb(library);
    copies.ensure.mockImplementation(async () => {
      attachedBeforeCopy = writes.some((write) => write.table === 'content_media_attachments');
      return true;
    });

    await scheduleContentBatch(db, 'acc-1', {
      contentType: 'event',
      brief: eventBrief,
      selectedMediaIds: [],
      slotCopies: [slot],
      platforms: ['facebook'],
      mode: 'schedule',
      existingCampaignId: 'camp-own',
    });

    expect(copies.ensure).toHaveBeenCalledWith(copies.service, 'acc-1', expect.arrayContaining(['art-1']));
    expect(attachedBeforeCopy).toBe(false);
    expect(writes.some((write) => write.table === 'content_media_attachments')).toBe(true);
  });

  it('still schedules when the copy cannot be made', async () => {
    copies.ensure.mockRejectedValue(new Error('database down'));

    const { result } = await run();

    expect(result).toMatchObject({ success: true });
  });
});
