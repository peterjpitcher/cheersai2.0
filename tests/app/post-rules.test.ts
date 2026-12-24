/**
 * The rules for a post before and after it is sent, each through the server
 * action. The database below applies the filters it is given, so a conditional
 * write that should match nothing really does change nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const requireAuthContextMock = vi.fn();
const enqueueMock = vi.fn();
const serviceMock = vi.fn();

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: requireAuthContextMock }));
vi.mock('@/lib/auth/features', () => ({ requireFeatureContext: () => requireAuthContextMock() }));
vi.mock('@/lib/tournament/queries', () => ({
  getTournamentById: async () => ({ id: 'tournament-1', sport: 'football' }),
  getFixtureById: async () => ({ id: 'fixture-1' }),
  getFixturesByTournament: async () => [],
}));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: enqueueMock }));
// These tests are about the posts themselves; the connection check has its own.
vi.mock('@/lib/publishing/preflight', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/publishing/preflight')>()),
  getMetaConnectionIssues: async () => [],
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/security/cron-auth', () => ({ verifyCronAuth: () => ({ authorised: true }) }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => serviceMock(),
  createServiceSupabaseClient: () => serviceMock(),
}));

type Row = Record<string, unknown>;

interface Database {
  tables: Record<string, Row[]>;
  /** Reads or writes of these tables fail. */
  failing: Set<string>;
  writes: Array<{ table: string; op: string; rows: number }>;
  /** Runs just before a write, to stand in for the sender moving first. */
  beforeWrite?: (table: string, op: string) => void;
}

function fakeSupabase(db: Database): { from: (table: string) => unknown; storage: unknown } {
  const from = (table: string): unknown => {
    let op = 'select';
    let values: Row | Row[] | null = null;
    const filters: Array<(row: Row) => boolean> = [];
    let limit = Infinity;
    let offset = 0;
    let sort: { key: string; ascending: boolean } | null = null;

    const run = (): { data: Row[] | null; error: unknown } => {
      if (db.failing.has(table)) return { data: null, error: { message: `${table} is unavailable`, code: '500' } };
      if (op !== 'select') db.beforeWrite?.(table, op);
      const rows = (db.tables[table] ??= []);
      if (op === 'insert') {
        const added = (Array.isArray(values) ? values : [values as Row]).map((row) => ({
          id: `00000000-0000-4000-8000-${String((nextId += 1)).padStart(12, '0')}`,
          ...row,
        }));
        rows.push(...added);
        db.writes.push({ table, op, rows: added.length });
        return { data: added, error: null };
      }
      const found = rows.filter((row) => filters.every((filter) => filter(row)));
      if (sort) {
        const { key, ascending } = sort;
        found.sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? '')) * (ascending ? 1 : -1));
      }
      // As the real database: no more than 1,000 rows come back at once.
      const matched = found.slice(offset, offset + Math.min(limit, 1000));
      if (op === 'update') matched.forEach((row) => Object.assign(row, values));
      if (op === 'delete') db.tables[table] = rows.filter((row) => !matched.includes(row));
      if (op !== 'select') db.writes.push({ table, op, rows: matched.length });
      return { data: matched.map((row) => ({ ...row })), error: null };
    };
    const one = async (): Promise<{ data: Row | null; error: unknown }> => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const where = (filter: (row: Row) => boolean): unknown => {
      filters.push(filter);
      return builder;
    };
    const write = (kind: string) => (next?: Row | Row[]): unknown => {
      op = kind;
      values = next ?? null;
      return builder;
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      order: (key: string, options?: { ascending?: boolean }) => {
        sort = { key, ascending: options?.ascending !== false };
        return builder;
      },
      range: (first: number, last: number) => {
        offset = first;
        limit = last - first + 1;
        return builder;
      },
      gte: (key: string, value: string) => where((row) => typeof row[key] === 'string' && (row[key] as string) >= value),
      lte: (key: string, value: string) => where((row) => typeof row[key] === 'string' && (row[key] as string) <= value),
      filter: () => builder,
      // JSON containment: every key asked for matches, and a listed id is in the list.
      contains: (key: string, wanted: Row) =>
        where((row) => Object.entries(wanted).every(([name, value]) => {
          const held = (row[key] as Row | null | undefined)?.[name];
          return Array.isArray(value) ? value.every((entry) => (held as unknown[] | undefined)?.includes(entry)) : held === value;
        })),
      returns: () => builder,
      limit: (count: number) => {
        limit = count;
        return builder;
      },
      insert: write('insert'),
      upsert: write('insert'),
      update: write('update'),
      delete: write('delete'),
      eq: (key: string, value: unknown) => where((row) => row[key] === value),
      neq: (key: string, value: unknown) => where((row) => row[key] !== value),
      in: (key: string, list: unknown[]) => where((row) => list.includes(row[key])),
      is: (key: string, value: unknown) => where((row) => (row[key] ?? null) === value),
      lt: (key: string, value: string) => where((row) => typeof row[key] === 'string' && (row[key] as string) < value),
      not: (key: string, operator: string, value: unknown) =>
        where((row) =>
          operator === 'is'
            ? (row[key] ?? null) !== value
            : !String(value).replace(/[()"]/g, '').split(',').includes(String(row[key])),
        ),
      maybeSingle: one,
      single: one,
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  };

  const storage = {
    from: () => ({
      createSignedUrls: async (paths: string[]) => ({
        data: paths.map((path) => ({ path, signedUrl: `https://signed.test/${path}`, error: null })),
        error: null,
      }),
    }),
  };

  return { from, storage };
}

const ACCOUNT = 'account-1';
const POST = '11111111-1111-4111-8111-111111111111';
const IMAGE_A = '22222222-2222-4222-8222-222222222222';
const IMAGE_B = '33333333-3333-4333-8333-333333333333';
const NOW = '2026-09-20T09:00:00.000Z';
const YESTERDAY = '2026-09-19T11:00:00.000Z';
const TOMORROW = '2026-09-21T11:00:00.000Z';

let db: Database;
let nextId = 0;

function post(overrides: Row = {}): Row {
  return {
    id: POST,
    account_id: ACCOUNT,
    status: 'scheduled',
    scheduled_for: TOMORROW,
    placement: 'feed',
    platform: 'facebook',
    deleted_at: null,
    prompt_context: null,
    ...overrides,
  };
}

function image(id: string, overrides: Row = {}): Row {
  return {
    id,
    account_id: ACCOUNT,
    media_type: 'image',
    file_name: `${id}.jpg`,
    storage_path: `${ACCOUNT}/${id}.jpg`,
    processed_status: 'ready',
    derived_variants: {},
    hidden_at: null,
    ...overrides,
  };
}

/** A connected brand with one post, so only the rule under test can refuse it. */
function seed(overrides: Row = {}, job?: string): void {
  db.tables = {
    content_items: [post(overrides)],
    content_variants: [{ id: 'variant-1', content_item_id: POST, body: 'Quiz on Monday.', media_ids: [IMAGE_A] }],
    media_assets: [image(IMAGE_A), image(IMAGE_B)],
    social_connections: [
      { id: 'conn-1', account_id: ACCOUNT, provider: 'facebook', status: 'active', access_token: 'token', metadata: { pageId: 'page-1' } },
    ],
    publish_jobs: job ? [{ id: 'job-1', content_item_id: POST, status: job }] : [],
  };
}

const row = (): Row => db.tables.content_items[0];
const actions = () => import('@/app/(app)/planner/actions');

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  enqueueMock.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  db = { tables: {}, failing: new Set(), writes: [] };
  const client = fakeSupabase(db);
  requireAuthContextMock.mockResolvedValue({
    supabase: client,
    accountId: ACCOUNT,
    features: { linkedin: false, pinterest: false, tournaments: false },
    role: 'owner',
  });
  serviceMock.mockReturnValue(client);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduling a batch', () => {
  async function schedule({
    platforms = ['facebook'] as string[],
    body = 'Quiz on Monday.',
    mediaIds = [IMAGE_A],
    scheduledAt = TOMORROW,
    typed = false,
  } = {}): Promise<{ error?: string; success?: boolean }> {
    db.tables.content_items = [{ id: 'draft-1', account_id: ACCOUNT, status: 'draft' }];
    db.tables.media_assets ??= [image(IMAGE_A), image(IMAGE_B)];
    const { createScheduledBatch } = await import('@/app/actions/content');
    return createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: {
        title: 'Quiz Night',
        eventName: 'Quiz Night',
        platforms,
        eventDate: '2026-10-15',
        eventTime: '19:00',
        placements: ['feed'],
      },
      selectedMediaIds: mediaIds,
      // `typed` is a caption the owner wrote out, published exactly as written.
      slotCopies: [{
        slotKey: 'slot-1',
        scheduledAt,
        copy: {
          facebook: { body, ...(typed ? { publishBodyOverride: body } : {}) },
          instagram: { body, ...(typed ? { publishBodyOverride: body } : {}) },
        },
      }],
      platforms,
      mode: 'schedule',
    } as Parameters<typeof createScheduledBatch>[0]);
  }

  /** The sender takes the first post while the batch is being released. */
  function senderTakesOne(then: () => void = () => undefined): void {
    db.beforeWrite = (table, op) => {
      const made = (db.tables.content_items ?? []).filter((item) => item.platform);
      if (table !== 'content_items' || op !== 'update' || !made.length) return;
      db.beforeWrite = undefined;
      (db.tables.publish_jobs ??= []).push({ content_item_id: made[0]!.id, account_id: ACCOUNT, status: 'in_progress' });
      made[0]!.status = 'publishing';
      then();
    };
  }

  it('names what was kept, and keeps the draft in Trash, when a batch fails part way', async () => {
    senderTakesOne();

    const result = await schedule({ platforms: ['facebook', 'instagram'] });

    expect(result).toMatchObject({ partial: true, error: expect.stringMatching(/Kept: Facebook, \w{3} \d+ \w{3}/) });
    expect(result.error).toContain('Your draft is in Trash');
    expect(db.tables.content_items!.find((item) => item.id === 'draft-1')!.deleted_at).toEqual(expect.any(String));
  });

  it('puts released posts back to draft before clearing up their jobs', async () => {
    const statuses: unknown[] = [];
    let releases = 0;
    db.beforeWrite = (table, op) => {
      const made = (db.tables.content_items ?? []).filter((item) => item.platform);
      // The first job delete of the undo: record what a sender would see.
      if (table === 'publish_jobs' && op === 'delete' && !statuses.length) statuses.push(...made.map((item) => item.status));
      // One row moves on during the release, so the release comes up short.
      if (table === 'content_items' && op === 'update' && made.length && !releases++) made[0]!.status = 'failed';
    };

    await schedule({ platforms: ['facebook', 'instagram'] });

    expect(statuses).toEqual(['failed', 'draft']);
  });

  it('does not offer the draft again when the batch cannot be cleared up', async () => {
    senderTakesOne(() => db.failing.add('publish_jobs'));

    const result = await schedule({ platforms: ['facebook', 'instagram'] });

    expect(result).toMatchObject({ partial: true, error: expect.stringContaining('could not clear up') });
  });

  /** The draft is claimed and handed back; nothing else is written. */
  function expectDraftUntouched(): void {
    expect(db.writes.filter((write) => write.table !== 'content_items' || write.op !== 'update')).toEqual([]);
    expect(db.tables.content_items).toEqual([expect.objectContaining({ id: 'draft-1', status: 'draft' })]);
    expect(db.tables.content_items![0]!.deleted_at ?? null).toBeNull();
  }

  const manyTags = 'Quiz #a #b #c #d #e #f';

  it.each([
    ['an Instagram post with no picture', { platforms: ['instagram'], mediaIds: [] }, 'Attach at least one media asset before scheduling.'],
    ['two pictures', { mediaIds: [IMAGE_A, IMAGE_B] }, 'Facebook and Instagram posts carry one image. Choose a single image, then try again.'],
    ['an empty caption', { body: '' }, 'Add post copy before scheduling.'],
    ['a caption over the Instagram limit', { platforms: ['instagram'], body: 'a'.repeat(2201) }, 'Instagram posts can be up to 2,200 characters. Shorten it before scheduling.'],
    ['too many Instagram hashtags', { platforms: ['instagram'], body: manyTags, typed: true }, 'Instagram allows up to 5 hashtags. Remove some before scheduling.'],
    ['a time that has passed', { scheduledAt: YESTERDAY }, 'That time has passed. Choose a new time. (Sat 19 Sep, 12:00)'],
  ])('refuses %s and writes nothing', async (_label, options, message) => {
    const result = await schedule(options);

    expect(result.error).toBe(message);
    expectDraftUntouched();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('refuses a video', async () => {
    db.tables.media_assets = [image(IMAGE_A, { media_type: 'video' })];

    const result = await schedule();

    expect(result.error).toBe('Facebook and Instagram posts can only carry images, not video.');
    expectDraftUntouched();
  });

  it('shows an error, not a success, when the media cannot be checked', async () => {
    db.failing.add('media_assets');

    const result = await schedule();

    expect(result.success).toBeUndefined();
    expect(result.error).toBeTruthy();
    expectDraftUntouched();
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});

describe('approving a draft', () => {
  it('refuses a draft dated yesterday and arms nothing', async () => {
    seed({ status: 'draft', scheduled_for: YESTERDAY });
    const { approveDraftContent } = await actions();

    const result = await approveDraftContent({ contentId: POST });

    expect(result).toEqual({ error: expect.stringContaining('Choose a new time') });
    expect(row().status).toBe('draft');
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('does not schedule a draft that changed while it was being checked', async () => {
    seed({ status: 'draft' });
    db.beforeWrite = (table) => {
      if (table === 'content_items') row().deleted_at = NOW;
    };
    const { approveDraftContent } = await actions();

    const result = await approveDraftContent({ contentId: POST });

    expect(result).toEqual({ error: 'This post has just changed. Refresh the page and try again.' });
    expect(row().status).toBe('draft');
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});

describe('changing a post', () => {
  const caption = async (body = 'New words'): Promise<unknown> => (await actions()).updatePlannerContentBody({ contentId: POST, body });
  const variantBody = (): unknown => db.tables.content_variants[0].body;

  it.each([
    ['a posted item', { status: 'posted' }, 'succeeded', 'already been published'],
    ['an item whose job has succeeded', { status: 'scheduled' }, 'succeeded', 'already been published'],
    ['an item being sent', { status: 'scheduled' }, 'in_progress', 'being sent right now'],
    ['an item that may already have gone', { status: 'scheduled' }, 'uncertain', 'could not confirm'],
    ['a deleted item', { deleted_at: NOW }, undefined, 'has been deleted'],
  ])('leaves the caption of %s alone', async (_label, overrides, job, message) => {
    seed(overrides, job);

    expect(await caption()).toEqual({ error: expect.stringContaining(message) });
    expect(variantBody()).toBe('Quiz on Monday.');
  });

  it('does not write over a caption changed since the owner started typing', async () => {
    seed({ status: 'scheduled' });

    const result = await (await actions()).updatePlannerContentBody({ contentId: POST, body: 'New words', baseBody: 'Quiz on Sunday.' });

    expect(result).toEqual({ error: expect.stringContaining('changed somewhere else'), currentBody: 'Quiz on Monday.' });
    expect(variantBody()).toBe('Quiz on Monday.');
  });

  it('saves when the caption is still the one the owner started from', async () => {
    seed({ status: 'scheduled' });

    const result = await (await actions()).updatePlannerContentBody({ contentId: POST, body: 'New words', baseBody: 'Quiz on Monday.\r\n' });

    expect(result).toMatchObject({ ok: true });
    expect(variantBody()).toBe('New words');
  });

  it('writes nothing when the sender takes the post between the read and the write', async () => {
    seed();
    db.beforeWrite = (table) => {
      if (table === 'content_items') row().status = 'publishing';
    };

    expect(await caption()).toEqual({ error: 'This post has just changed. Refresh the page and try again.' });
    expect(variantBody()).toBe('Quiz on Monday.');
  });

  it('refuses a caption over the platform limit', async () => {
    seed({ platform: 'instagram' });

    expect(await caption('a'.repeat(2201))).toEqual({ error: expect.stringContaining('2,200 characters') });
    expect(variantBody()).toBe('Quiz on Monday.');
  });

  it('shows the failure when the job cannot be checked', async () => {
    seed();
    db.failing.add('publish_jobs');

    await expect(caption()).rejects.toMatchObject({ message: 'publish_jobs is unavailable' });
    expect(variantBody()).toBe('Quiz on Monday.');
  });

  it('refuses a second picture on a Facebook post', async () => {
    seed();
    const { updatePlannerContentMedia } = await actions();

    const result = await updatePlannerContentMedia({ contentId: POST, media: [{ assetId: IMAGE_A }, { assetId: IMAGE_B }] });

    expect(result).toEqual({ error: expect.stringContaining('carry one image') });
    expect(db.tables.content_variants[0].media_ids).toEqual([IMAGE_A]);
  });

  it('will not swap the pictures of a posted item from Create', async () => {
    seed({ status: 'posted' });
    const { attachMediaToContent } = await import('@/app/actions/media');

    const result = await attachMediaToContent(POST, []);

    expect(result.error).toContain('already been published');
    expect(db.writes).toEqual([]);
  });
});

describe('deleting', () => {
  it('hides a posted item and keeps its record through every kind of purge', async () => {
    seed({ status: 'posted' }, 'succeeded');
    const { deletePlannerContent, permanentlyDeletePlannerContent, permanentlyDeleteAllTrashedPlannerContent } = await actions();

    expect(await deletePlannerContent({ contentId: POST })).toMatchObject({ ok: true, posted: true });
    expect(row().deleted_at).toBe(NOW);
    expect(db.tables.publish_jobs).toHaveLength(1);

    expect(await permanentlyDeletePlannerContent({ contentId: POST })).toEqual({
      error: expect.stringContaining('its record is kept'),
    });
    expect(await permanentlyDeleteAllTrashedPlannerContent({})).toMatchObject({ deletedCount: 0, keptCount: 1 });

    // Long past the restore window, the nightly purge still leaves it.
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    const { POST: purge } = await import('@/app/api/cron/purge-trash/route');
    const response = await purge(new Request('https://app.test/api/cron/purge-trash', { method: 'POST' }));

    expect(response.status).toBe(200);
    expect(db.tables.content_items).toHaveLength(1);
    expect(db.tables.publish_jobs).toHaveLength(1);
  });

  it('keeps an item whose send succeeded though its status does not say so', async () => {
    seed({ status: 'failed', deleted_at: YESTERDAY }, 'succeeded');
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    const { POST: purge } = await import('@/app/api/cron/purge-trash/route');

    await purge(new Request('https://app.test/api/cron/purge-trash', { method: 'POST' }));

    expect(db.tables.content_items).toHaveLength(1);
  });

  it('still purges an item that never went out', async () => {
    seed({ status: 'draft', deleted_at: YESTERDAY });
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    const { POST: purge } = await import('@/app/api/cron/purge-trash/route');

    await purge(new Request('https://app.test/api/cron/purge-trash', { method: 'POST' }));

    expect(db.tables.content_items).toEqual([]);
  });
});

describe('restoring', () => {
  const restore = async (): Promise<unknown> => (await actions()).restorePlannerContent({ contentId: POST });

  it('brings an overdue post back as a draft and queues nothing', async () => {
    seed({ scheduled_for: YESTERDAY, deleted_at: NOW });

    const result = await restore();

    expect(result).toMatchObject({ ok: true, status: 'draft', notice: expect.stringContaining('draft') });
    expect(row()).toMatchObject({ status: 'draft', deleted_at: null });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('brings a post that could not be sent back as a draft, saying why', async () => {
    seed({ deleted_at: NOW, platform: 'instagram' });

    const result = await restore();

    expect(result).toMatchObject({ status: 'draft', notice: expect.stringContaining('Connect Instagram') });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('puts a post with time to spare back in the queue', async () => {
    seed({ deleted_at: NOW });

    expect(await restore()).toMatchObject({ status: 'scheduled', notice: expect.stringContaining('It will be posted on') });
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });
});

describe('the post page', () => {
  it('shows pictures in the order chosen', async () => {
    seed();
    // The database hands the rows back in its own order.
    db.tables.content_variants[0].media_ids = [IMAGE_B, IMAGE_A];
    db.tables.content_items[0].content_variants = [{ body: 'Quiz', media_ids: [IMAGE_B, IMAGE_A] }];
    const { getPlannerContentDetail } = await import('@/lib/planner/data');

    const detail = await getPlannerContentDetail(POST);

    expect(detail?.media.map((media) => media.id)).toEqual([IMAGE_B, IMAGE_A]);
  });
});

describe('publishing a fixture now', () => {
  const publishNow = async (): Promise<{ success: boolean; error?: string }> =>
    (await import('@/app/actions/tournament')).publishNowFixture('tournament-1', 'fixture-1');

  it('sends nothing when a post could not be sent, and says why', async () => {
    seed({ status: 'draft', prompt_context: { source: 'tournament', tournament_fixture_id: 'fixture-1' } });
    db.tables.content_variants[0].media_ids = [IMAGE_A, IMAGE_B];

    const result = await publishNow();

    expect(result).toEqual({
      success: false,
      error: 'Nothing was sent. Facebook post: Facebook and Instagram posts carry one image. Choose a single image, then try again.',
    });
    expect(db.writes).toEqual([]);
  });
});

describe('the readiness check used at sending', () => {
  it.each([
    ['two pictures', [image(IMAGE_A), image(IMAGE_B)], 'carry one image'],
    ['a video', [image(IMAGE_A, { media_type: 'video' })], 'not video'],
  ])('refuses %s', async (_label, assets, message) => {
    seed();
    db.tables.media_assets = assets;
    db.tables.content_variants[0].media_ids = assets.map((asset) => asset.id);
    const { getPublishReadinessIssues } = await import('@/lib/publishing/preflight');

    const issues = await getPublishReadinessIssues({
      supabase: serviceMock() as never,
      accountId: ACCOUNT,
      contentId: POST,
      platform: 'facebook',
      placement: 'feed',
    });

    expect(issues.map((issue) => issue.message).join(' ')).toContain(message);
  });
});

// ---------------------------------------------------------------------------
// What the composer makes can be restored, approved, moved and sent
// ---------------------------------------------------------------------------

const LINK = 'https://www.the-anchor.pub/events/quiz';
const SLOT_LINK = 'https://l.the-anchor.pub/abc123';
const FIVE_TAGS = ['#QuizNight', '#Pub', '#Stanwell', '#Heathrow', '#MondayNight'];
const INSTAGRAM_CONNECTION = {
  id: 'conn-2', account_id: ACCOUNT, provider: 'instagram', status: 'active', access_token: 'token', metadata: { igBusinessId: 'ig-1' },
};

describe('a post as the composer writes it', () => {
  async function scheduleComposed(
    platform: 'facebook' | 'instagram',
    slotLink?: string,
    words = 'Quiz night returns to the bar. Gather a team of up to six.',
  ): Promise<string> {
    seed();
    db.tables.content_items = [{ id: 'draft-1', account_id: ACCOUNT, status: 'draft' }];
    db.tables.content_variants = [];
    db.tables.social_connections.push(INSTAGRAM_CONNECTION);
    const { scheduleContentBatch } = await import('@/lib/content/schedule-batch');
    const copy = {
      body: words,
      hashtags: FIVE_TAGS,
    };
    const result = await scheduleContentBatch(serviceMock() as never, ACCOUNT, {
      contentType: 'event',
      brief: {
        title: 'Quiz Night', eventName: 'Quiz Night', platforms: [platform], eventDate: '2026-10-15', eventTime: '19:00',
        placements: ['feed'], ctaLinks: { facebook: LINK, instagram: LINK },
      },
      selectedMediaIds: [IMAGE_A],
      slotCopies: [{ slotKey: 'slot-1', scheduledAt: TOMORROW, copy: { facebook: copy, instagram: copy } }],
      platforms: [platform],
      mode: 'schedule',
      ...(slotLink ? { facebookPostLinks: new Map([['slot-1', slotLink]]) } : {}),
    } as never);
    expect(result.error).toBeUndefined();
    const made = db.tables.content_items.find((item) => item.id !== 'draft-1')!;
    made.deleted_at ??= null;
    enqueueMock.mockClear();
    return made.id as string;
  }

  it.each([
    ['a Facebook post with a link and five hashtags', 'facebook' as const, undefined],
    ['a Facebook post with its own link from the management app', 'facebook' as const, SLOT_LINK],
    ['an Instagram post with link in bio and five hashtags', 'instagram' as const, undefined],
  ])('keeps %s scheduled through delete and undo, approve, re-time and publish now', async (_label, platform, slotLink) => {
    const contentId = await scheduleComposed(platform, slotLink);
    const made = (): Row => db.tables.content_items.find((item) => item.id === contentId)!;
    const planner = await actions();
    const stored = db.tables.content_variants.find((variant) => variant.content_item_id === contentId)!.body as string;
    expect(stored.match(/#\w+/g)).toHaveLength(5);
    expect(stored).toMatch(platform === 'instagram' ? /link in bio|details in bio/i : new RegExp(slotLink ?? LINK));

    await planner.deletePlannerContent({ contentId });
    expect(await planner.restorePlannerContent({ contentId })).toMatchObject({ status: 'scheduled', notice: expect.stringContaining('It will be posted on') });

    made().status = 'draft';
    expect(await planner.approveDraftContent({ contentId })).toMatchObject({ status: 'scheduled' });

    expect(await planner.updatePlannerContentSchedule({ contentId, date: '2026-09-22', time: '12:00' })).toMatchObject({ ok: true });
    expect(await planner.publishPlannerContentNow({ contentId })).toMatchObject({ ok: true });
  });

  it('keeps a food time the owner typed, as the composer did', async () => {
    const contentId = await scheduleComposed('facebook', undefined, 'Food served from 12pm before the quiz.');
    const planner = await actions();

    await planner.deletePlannerContent({ contentId });
    expect(await planner.restorePlannerContent({ contentId })).toMatchObject({ status: 'scheduled', notice: expect.stringContaining('It will be posted on') });
  });

  it.each([
    ['a link nobody gave it', 'Book at https://somewhere-else.example/win now.'],
    ['a template left unfilled', 'Join us for {{event_name}} tonight.'],
  ])('still refuses %s', async (_label, body) => {
    seed({ status: 'draft', prompt_context: { brief: { ctaLinks: { facebook: LINK } } } });
    db.tables.content_variants[0].body = body;

    expect(await (await actions()).approveDraftContent({ contentId: POST })).toEqual({ error: expect.stringContaining('quality checks') });
  });

  it('passes the placement when it makes the job', async () => {
    seed({ status: 'draft', placement: 'story' });
    db.tables.media_assets[0].derived_variants = { story: 'story.jpg' };
    db.tables.content_variants[0].body = '';

    await (await actions()).approveDraftContent({ contentId: POST });

    expect(enqueueMock).toHaveBeenCalledWith(expect.objectContaining({ placement: 'story' }));
  });

  it('allows a words-only Facebook post but not an Instagram one', async () => {
    seed({ status: 'draft' });
    db.tables.content_variants[0].media_ids = [];
    expect(await (await actions()).approveDraftContent({ contentId: POST })).toMatchObject({ status: 'scheduled' });

    seed({ status: 'draft', platform: 'instagram' });
    db.tables.social_connections = [INSTAGRAM_CONNECTION];
    db.tables.content_variants[0].media_ids = [];
    expect(await (await actions()).approveDraftContent({ contentId: POST })).toEqual({ error: expect.stringContaining('media asset') });
  });
});

describe('a post that reached Google', () => {
  it.each(['sent', 'claimed', 'uncertain'])('is kept when its Google post is %s', async (state) => {
    seed({ status: 'failed', deleted_at: YESTERDAY });
    db.tables.gbp_posts = [{ id: 'g-1', account_id: ACCOUNT, content_item_id: POST, state }];

    expect(await (await actions()).permanentlyDeletePlannerContent({ contentId: POST })).toEqual({
      error: expect.stringContaining('its record is kept'),
    });
    expect(db.tables.content_items).toHaveLength(1);
  });
});

describe('the publish job', () => {
  const job = (id: string, status: string, extra: Row = {}): Row => ({
    id, content_item_id: POST, account_id: ACCOUNT, status, error_code: null, created_at: YESTERDAY, next_attempt_at: YESTERDAY, ...extra,
  });
  const jobs = (): Row[] => db.tables.publish_jobs;
  const restore = async (): Promise<unknown> => (await actions()).restorePlannerContent({ contentId: POST });
  const move = async (): Promise<unknown> =>
    (await actions()).updatePlannerContentSchedule({ contentId: POST, date: '2026-09-22', time: '12:00' });

  it.each([['queued'], ['failed'], ['held']])('re-arms a %s job left behind when a post is restored', async (status) => {
    seed({ deleted_at: NOW });
    db.tables.publish_jobs = [job('job-1', status)];

    await restore();

    expect(jobs()[0]).toMatchObject({ status: 'queued', next_attempt_at: TOMORROW });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('re-arms only the newest failed job', async () => {
    seed({ status: 'failed' });
    db.tables.publish_jobs = [job('older', 'failed', { created_at: '2026-09-01T00:00:00.000Z' }), job('newer', 'failed')];

    await move();

    expect(jobs().map((row) => row.status)).toEqual(['failed', 'queued']);
  });

  it.each([['in_progress'], ['succeeded']])('re-arms no failed job beside a %s one', async (status) => {
    const press = [
      { seeded: { status: 'draft' }, run: async () => (await actions()).approveDraftContent({ contentId: POST }) },
      { seeded: { deleted_at: NOW }, run: restore },
      { seeded: { status: 'failed' }, run: move },
      {
        seeded: { status: 'failed', prompt_context: { source: 'tournament', tournament_fixture_id: 'fixture-1' } },
        run: async () => (await import('@/app/actions/tournament')).publishNowFixture('tournament-1', 'fixture-1'),
      },
    ];
    for (const { seeded, run } of press) {
      seed(seeded);
      db.tables.publish_jobs = [job('live', status), job('old', 'failed')];
      await run();
      expect(jobs().map((entry) => entry.status)).toEqual([status, 'failed']);
    }
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('passes the placement when restore or a new time makes the job', async () => {
    const story = (overrides: Row): void => {
      seed({ placement: 'story', ...overrides });
      db.tables.media_assets[0].derived_variants = { story: 'story.jpg' };
      db.tables.content_variants[0].body = '';
      enqueueMock.mockClear();
    };
    story({ deleted_at: NOW });
    await restore();
    expect(enqueueMock).toHaveBeenCalledWith(expect.objectContaining({ placement: 'story' }));

    story({ status: 'failed' });
    await move();
    expect(enqueueMock).toHaveBeenCalledWith(expect.objectContaining({ placement: 'story' }));
  });

  it.each([['in_progress'], ['uncertain']])('creates and re-arms nothing on restore beside a %s job', async (status) => {
    seed({ deleted_at: NOW });
    db.tables.publish_jobs = [job('job-1', status)];

    await restore();

    expect(jobs()).toHaveLength(1);
    expect(jobs()[0].status).toBe(status);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('creates nothing on restore for a post that is publishing', async () => {
    seed({ status: 'publishing', deleted_at: NOW });

    await restore();

    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('re-arms the job the sender refused while a delete was being undone', async () => {
    seed();
    db.tables.publish_jobs = [job('job-1', 'queued')];
    db.beforeWrite = (table, op) => {
      // The sender takes the job as it is about to be removed, then refuses the hidden post.
      if (table === 'publish_jobs' && op === 'delete') jobs()[0].status = 'in_progress';
      if (table === 'content_items' && row().deleted_at) {
        Object.assign(jobs()[0], { status: 'failed', error_code: 'CONTENT_NOT_PUBLISHABLE' });
      }
    };

    await (await actions()).deletePlannerContent({ contentId: POST });

    expect(row().deleted_at).toBeNull();
    expect(jobs()[0]).toMatchObject({ status: 'queued', error_code: null, next_attempt_at: TOMORROW });
  });

  const UNCONFIRMED = 'We could not confirm whether this post went out. Open it and answer the question first.';

  it.each([
    ['an uncertain job', job('job-1', 'uncertain')],
    ['a failed job marked unconfirmed', job('job-1', 'failed', { error_code: 'SEND_UNCONFIRMED' })],
  ])('answers with the question for %s, whatever is pressed', async (_label, stuck) => {
    for (const press of [
      async () => (await actions()).deletePlannerContent({ contentId: POST }),
      async () => (await actions()).updatePlannerContentBody({ contentId: POST, body: 'New words' }),
      async () => (await actions()).archivePlannerFailure({ contentId: POST }),
      move,
    ]) {
      seed({ status: 'failed' });
      db.tables.publish_jobs = [{ ...stuck }];
      expect(await press()).toEqual({ error: UNCONFIRMED });
      expect(row().deleted_at).toBeNull();
      expect(jobs()[0].status).toBe(stuck.status);
    }
  });

  it('leaves an unconfirmed send out of a calendar fill undo', async () => {
    seed({ status: 'failed' });
    db.tables.publish_jobs = [job('job-1', 'failed', { error_code: 'SEND_UNCONFIRMED' })];
    const { rollbackCalendarPlan } = await import('@/lib/content/calendar-fill-apply');

    const outcome = await rollbackCalendarPlan(
      { db: serviceMock() as never },
      { accountId: ACCOUNT } as never,
      { created: [{ batchKey: 'b', slotKeys: [], contentItemIds: [POST], campaignId: null, createdCampaign: false }], moved: [] } as never,
    );

    expect(outcome.skipped).toHaveLength(1);
    expect(row().deleted_at).toBeNull();
  });

  it('says so, and leaves the post a draft that is not undone, when approve finds the job taken', async () => {
    seed({ status: 'draft' });
    db.tables.publish_jobs = [job('job-1', 'queued')];
    db.beforeWrite = (table) => {
      if (table === 'publish_jobs') jobs()[0].status = 'in_progress';
    };

    const result = await (await actions()).approveDraftContent({ contentId: POST });

    expect(result).toEqual({ error: expect.stringContaining('being sent right now') });
    expect(jobs()[0].status).toBe('in_progress');
  });

  it('puts the old time back when the send starts while the post is being moved', async () => {
    seed({ status: 'failed' });
    db.tables.publish_jobs = [job('job-1', 'queued')];
    db.beforeWrite = (table) => {
      if (table === 'publish_jobs') jobs()[0].status = 'in_progress';
    };

    expect(await move()).toEqual({ error: expect.stringContaining('being sent right now') });
    expect(row()).toMatchObject({ scheduled_for: TOMORROW, status: 'failed' });
  });

  it('returns the reason for a past time', async () => {
    seed();

    const result = await (await actions()).updatePlannerContentSchedule({ contentId: POST, date: '2026-09-19', time: '12:00' });

    expect(result).toEqual({ error: 'That time has already passed. Choose a future time.' });
  });

  it('does not let Publish now on a fixture take a job the sender has taken', async () => {
    seed({ status: 'scheduled', prompt_context: { source: 'tournament', tournament_fixture_id: 'fixture-1' } });
    db.tables.publish_jobs = [job('job-1', 'queued')];
    db.beforeWrite = (table) => {
      if (table === 'publish_jobs') jobs()[0].status = 'in_progress';
    };
    const { publishNowFixture } = await import('@/app/actions/tournament');

    const result = await publishNowFixture('tournament-1', 'fixture-1');

    expect(result).toEqual({ success: false, error: expect.stringContaining('being sent right now') });
    expect(jobs()[0].status).toBe('in_progress');
  });

  it('does not send a fixture post again while its last send is unconfirmed', async () => {
    seed({ status: 'failed', prompt_context: { source: 'tournament', tournament_fixture_id: 'fixture-1' } });
    db.tables.publish_jobs = [job('job-1', 'failed', { error_code: 'SEND_UNCONFIRMED' })];
    const { publishNowFixture } = await import('@/app/actions/tournament');

    expect(await publishNowFixture('tournament-1', 'fixture-1')).toEqual({ success: false, error: UNCONFIRMED });
    expect(jobs()[0].status).toBe('failed');
    expect(row().status).toBe('failed');
  });
});

describe('deleting a LinkedIn post as it is taken to be sent', () => {
  it('puts it back', async () => {
    seed({ platform: 'linkedin' });
    db.tables.platform_send_jobs = [{ id: 's-1', account_id: ACCOUNT, content_item_id: POST, platform: 'linkedin', state: 'pending' }];
    db.beforeWrite = (table) => {
      if (table === 'content_items' && !row().deleted_at) db.tables.platform_send_jobs[0].state = 'sending';
    };

    const result = await (await actions()).deletePlannerContent({ contentId: POST });

    expect(result).toEqual({ error: expect.stringContaining('being sent') });
    expect(row().deleted_at).toBeNull();
  });
});

describe('the trash with many posts that went out', () => {
  function fill(): void {
    seed({ status: 'draft', deleted_at: '2026-09-02T00:00:00.000Z' });
    db.tables.content_items[0].id = 'never-sent';
    const sent = Array.from({ length: 1100 }, (_, index) =>
      post({ id: `sent-${index}`, status: index % 2 ? 'posted' : 'failed', deleted_at: '2026-09-01T00:00:00.000Z' }),
    );
    db.tables.content_items.unshift(...sent);
    db.tables.publish_jobs = sent.map((item) => ({ id: `job-${item.id as string}`, content_item_id: item.id, status: 'succeeded' }));
  }

  it('empties the posts that never went out, however many are kept ahead of them', async () => {
    fill();

    const result = await (await actions()).permanentlyDeleteAllTrashedPlannerContent({});

    expect(result).toMatchObject({ deletedCount: 1, keptCount: 1100 });
  });

  it('purges it on the nightly run', async () => {
    fill();
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    const { POST: purge } = await import('@/app/api/cron/purge-trash/route');

    await purge(new Request('https://app.test/api/cron/purge-trash', { method: 'POST' }));

    expect(db.tables.content_items).toHaveLength(1100);
  });

  it('lists only the posts that never went out', async () => {
    fill();
    db.tables.content_items.at(-1)!.platform = 'facebook';
    const { getPlannerOverview } = await import('@/lib/planner/data');

    const overview = await getPlannerOverview();

    expect(overview.trash.map((item) => item.id)).toEqual(['never-sent']);
  });
});

describe('scheduling some of the dates on a draft', () => {
  const slot = (key: string, date: string) => ({ key, date, time: '12:00', source: 'manual' });
  const card = (slotKey: string) => ({ slotKey, status: 'ready', copy: { facebook: { body: slotKey }, instagram: { body: slotKey } } });

  async function scheduleFirstOf(draft: Row) {
    db.tables.content_items = [draft];
    db.tables.media_assets ??= [image(IMAGE_A)];
    const { createScheduledBatch } = await import('@/app/actions/content');
    return createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: { title: 'Quiz', eventName: 'Quiz', platforms: ['facebook'], eventDate: '2026-10-15', eventTime: '19:00', placements: ['feed'] },
      selectedMediaIds: [IMAGE_A],
      slotCopies: [{ slotKey: 'one', scheduledAt: '2026-09-21T11:00:00.000Z', copy: { facebook: { body: 'One.' }, instagram: { body: 'One.' } } }],
      platforms: ['facebook'],
      mode: 'schedule',
    } as Parameters<typeof createScheduledBatch>[0]);
  }

  const draft = (): Row => ({
    id: 'draft-1',
    account_id: ACCOUNT,
    status: 'draft',
    body_draft: {
      revision: 'r1',
      selectedSlots: [slot('one', '2026-09-21'), slot('two', '2026-09-22'), slot('three', '2026-09-23')],
      generatedSlotCopies: [card('one'), card('two')],
    },
  });

  it('keeps the draft in Drafts holding only the rest', async () => {
    const result = (await scheduleFirstOf(draft())) as { success?: boolean; notice?: string };

    expect(result.success).toBe(true);
    expect(result.notice).toBe('2 dates you have not scheduled yet are still in Drafts.');
    const kept = db.tables.content_items!.find((item) => item.id === 'draft-1')!;
    expect(kept.deleted_at).toBeNull();
    const body = kept.body_draft as { selectedSlots: Array<{ key: string }>; generatedSlotCopies: Array<{ slotKey: string }>; revision: string };
    expect(body.selectedSlots.map((item) => item.key)).toEqual(['two', 'three']);
    expect(body.generatedSlotCopies.map((item) => item.slotKey)).toEqual(['two']);
    expect(body.revision).not.toBe('r1');
  });

  it('refuses a post already made from the draft, and leaves the draft where it was', async () => {
    const stale = draft();
    (stale.body_draft as Row).scheduledSlotKeys = ['one'];

    const result = await scheduleFirstOf(stale);

    expect(result.error).toContain('already been scheduled');
    expect(db.tables.content_items).toHaveLength(1);
    expect(db.tables.content_items![0]!.deleted_at).toBeNull();
  });
});
