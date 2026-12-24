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

beforeEach(() => {
  enqueueAndDispatch.mockReset();
});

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

describe('once the posts are released', () => {
  it('keeps them when a publish job cannot be made, as the sender makes it', async () => {
    const db = world();
    enqueueAndDispatch.mockImplementation(async () => {
      throw new Error('queue down');
    });

    const result = await scheduleContentBatch(withIds(db), 'acc-1', batch);

    expect(result.success).toBe(true);
    expect(db.tables.content_items!.map((row) => row.status)).toEqual(['scheduled']);
  });

  it('takes back the first lot when the second cannot be released', async () => {
    const db = world();
    db.tables.accounts = [{ id: 'acc-1', linkedin_enabled: true, pinterest_enabled: false }];
    db.tables.social_connections = [{ id: 'li', account_id: 'acc-1', provider: 'linkedin', status: 'active', platform_account_id: 'org' }];
    db.tables.token_vault = [{ id: 't', social_connection_id: 'li', account_id: 'acc-1', token_type: 'access' }];
    db.fail({ table: 'content_items', operation: 'update', when: (row) => row.status === 'scheduled' });

    const result = await scheduleContentBatch(withIds(db), 'acc-1', {
      ...batch,
      mode: 'queue_now',
      platforms: ['facebook', 'linkedin'],
      brief: { ...batch.brief, platforms: ['facebook', 'linkedin'] },
      slotCopies: [{ ...batch.slotCopies[0]!, copy: { ...batch.slotCopies[0]!.copy, linkedin: { body: 'Quiz.' } } }],
    });

    expect(result.error).toContain('nothing was scheduled');
    expect(db.tables.content_items).toEqual([]);
  });

  it('keeps a post a sender has taken in its own table, and deletes the rest', async () => {
    const db = world();
    // Ids are given in order: the campaign first, then the two posts.
    db.tables.gbp_posts = [{ account_id: 'acc-1', content_item_id: 'content_items-2', state: 'claimed', claimed_at: '2099-01-01T00:00:00Z' }];
    db.fail({ table: 'content_items', operation: 'update', when: (row) => row.status === 'scheduled' });

    const result = await scheduleContentBatch(withIds(db), 'acc-1', {
      ...batch,
      slotCopies: [batch.slotCopies[0]!, { ...batch.slotCopies[0]!, slotKey: 'b', scheduledAt: '2099-01-06T11:00:00.000Z' }],
    });

    expect(result.partial).toBe(true);
    expect(result.error).toContain('Kept: Facebook');
    expect(db.tables.content_items!.map((row) => [row.id, row.status])).toEqual([['content_items-2', 'scheduled']]);
    expect(db.tables.campaigns).toHaveLength(1);
  });

  const long = {
    ...batch,
    contentType: 'weekly_recurring' as const,
    brief: { title: 'Lunch', platforms: ['facebook', 'instagram'], daysOfWeek: [1], time: '11:00', endDate: '2100-03-01', placement: 'feed' },
    platforms: ['facebook' as const, 'instagram' as const],
    existingCampaignId: 'camp-1',
    slotCopies: Array.from({ length: 52 }, (_, week) => ({
      ...batch.slotCopies[0]!,
      slotKey: `week-${week}`,
      scheduledAt: new Date(Date.UTC(2099, 0, 5 + week * 7, 11)).toISOString(),
    })),
  };
  const longWorld = () => {
    const db = world();
    db.tables.campaigns = [{ id: 'camp-1', account_id: 'acc-1', campaign_type: 'weekly' }];
    return db;
  };

  it('releases more posts than one request can name', async () => {
    const db = longWorld();

    expect((await scheduleContentBatch(withIds(db), 'acc-1', long)).success).toBe(true);

    expect(db.tables.content_items!.filter((row) => row.status === 'scheduled')).toHaveLength(104);
  });

  it('undoes all of them too', async () => {
    const db = longWorld();
    db.fail({ table: 'content_items', operation: 'update', when: (row) => row.status === 'scheduled' });

    const result = await scheduleContentBatch(withIds(db), 'acc-1', long);

    expect(result.error).toContain('nothing was scheduled');
    expect(db.tables.content_items).toEqual([]);
  });
});

describe('captions and the banner setting', () => {
  it('refuses a feed post whose caption is blank, even with a link to add', async () => {
    const db = world();

    const result = await scheduleContentBatch(withIds(db), 'acc-1', {
      ...batch,
      brief: { ...batch.brief, ctaLinks: { facebook: 'https://pub.test/book' } },
      slotCopies: [{ ...batch.slotCopies[0]!, copy: { facebook: { body: '  ' }, instagram: { body: '' } } }],
    });

    expect(result.error).toBe('Add post copy before scheduling.');
    expect(db.tables.content_items).toEqual([]);
  });

  it.each([
    ['no saved settings', []],
    ['no saved choice', [{ account_id: 'acc-1', banners_enabled: null }]],
    ["another brand's choice", [{ account_id: 'acc-2', banners_enabled: false }]],
  ])('keeps the banner on with %s', async (_label, defaults) => {
    const db = world();
    db.tables.posting_defaults = defaults;

    await scheduleContentBatch(withIds(db), 'acc-1', batch);

    expect(db.tables.content_variants![0]!.banner_enabled).toBe(true);
  });
});
