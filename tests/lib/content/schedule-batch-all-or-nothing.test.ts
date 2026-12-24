import { beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleContentBatch } from '@/lib/content/schedule-batch';

import { filteringDb, type Row } from '../../helpers/filtering-db';

/** A batch is saved whole or not at all, and the brand's banner switch is honoured. */

const enqueueAndDispatch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch }));
vi.mock('@/lib/publishing/preflight', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/publishing/preflight')>()),
  getMetaConnectionIssues: async () => [],
}));

function world(bannersEnabled = true) {
  return filteringDb({
    media_assets: [{ id: 'art-1', account_id: 'acc-1', media_type: 'image', derived_variants: { story: 'derived/art-1/story.jpg' } }],
    posting_defaults: [{ account_id: 'acc-1', banners_enabled: bannersEnabled }],
    content_items: [],
    content_variants: [],
    campaigns: [],
  });
}

/** The stand-in gives rows no ids of its own, so they are added as rows go in. */
function withIds(db: ReturnType<typeof world>) {
  let next = 0;
  const from = (table: string) => {
    const builder = db.client.from(table) as Record<string, (value: unknown) => unknown>;
    const insert = builder.insert!;
    builder.insert = (value: unknown) =>
      insert((Array.isArray(value) ? value : [value]).map((row) => ({ id: `${table}-${(next += 1)}`, ...(row as Row) })));
    return builder;
  };
  return { from } as never;
}

const batch = {
  contentType: 'event' as const,
  brief: { title: 'Quiz', eventName: 'Quiz', platforms: ['facebook'], eventDate: '2099-01-15', eventTime: '19:00', placements: ['feed'] },
  selectedMediaIds: ['art-1'],
  slotCopies: [
    { slotKey: 'a', scheduledAt: '2099-01-05T11:00:00.000Z', copy: { facebook: { body: 'Quiz.' }, instagram: { body: 'Quiz.' } } },
  ],
  platforms: ['facebook' as const],
  mode: 'schedule' as const,
};

beforeEach(() => enqueueAndDispatch.mockReset());

describe('saving a batch', () => {
  it('releases the posts only after everything is written', async () => {
    const db = world();

    expect((await scheduleContentBatch(withIds(db), 'acc-1', batch)).success).toBe(true);

    expect(db.tables.content_items!.map((row) => row.status)).toEqual(['scheduled']);
  });

  it.each([
    ['the pictures cannot be attached', 'content_media_attachments', 'insert'],
    ['the posts cannot be released', 'content_items', 'update'],
  ] as const)('leaves nothing behind when %s', async (_when, table, operation) => {
    const db = world();
    db.fail({ table, operation });

    const result = await scheduleContentBatch(withIds(db), 'acc-1', batch);

    expect(result.error).toContain('nothing was scheduled');
    expect(db.tables.content_items).toEqual([]);
    expect(db.tables.content_variants).toEqual([]);
    expect(db.tables.campaigns).toEqual([]);
  });

  it('does not report success when the release moves no rows', async () => {
    const db = world();
    const client = withIds(db) as unknown as { from: (table: string) => Record<string, unknown> };
    const from = client.from;
    const silent = {
      from: (table: string) => {
        const builder = from(table);
        if (table === 'content_items') {
          const update = builder.update as (value: unknown) => Record<string, (...args: unknown[]) => unknown>;
          builder.update = (value: unknown) => {
            const chain = update(value);
            chain.eq!('account_id', 'no-such-account');
            return chain;
          };
        }
        return builder;
      },
    };

    const result = await scheduleContentBatch(silent as never, 'acc-1', batch);

    expect(result.success).toBeUndefined();
    expect(result.error).toContain('nothing was scheduled');
  });

  it('says it cannot tell when the undo fails too', async () => {
    const db = world();
    db.fail({ table: 'content_media_attachments', operation: 'insert' });
    db.fail({ table: 'content_items', operation: 'delete' });

    const result = await scheduleContentBatch(withIds(db), 'acc-1', batch);

    expect(result.partial).toBe(true);
    // What is left is a draft, which is never sent.
    expect(db.tables.content_items!.map((row) => row.status)).toEqual(['draft']);
  });
});

describe('the automatic date banner', () => {
  it.each([[true], [false]])('follows the brand switch (%s)', async (enabled) => {
    const db = world(enabled);

    await scheduleContentBatch(withIds(db), 'acc-1', batch);

    expect(db.tables.content_variants![0]!.banner_enabled).toBe(enabled);
  });
});
