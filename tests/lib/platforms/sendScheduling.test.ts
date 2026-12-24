import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleContentBatch } from '@/lib/content/schedule-batch';
import type { Platform, PlatformCopy } from '@/types/content';

/** Scheduling LinkedIn posts and pins: stories, media rules, pin fields, never a publish job. */

const enqueueAndDispatch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch }));

type Row = Record<string, unknown>;

interface World {
  switchedOn?: boolean;
  board?: string | null;
  website?: string | null;
  media?: Array<{ id: string; media_type: string }>;
  /** The brand's LinkedIn and Pinterest connections: their status, or none at all. */
  connection?: 'active' | 'needs_action' | null;
  connectionLookupFails?: boolean;
}

function recordingDb({
  switchedOn = true,
  board = '999',
  website = 'https://example.test',
  media = [],
  connection = 'active',
  connectionLookupFails = false,
}: World = {}) {
  const writes: Array<{ table: string; rows: Row[] }> = [];
  /** Every table asked, in order. */
  const tables: string[] = [];
  const from = (table: string) => {
    tables.push(table);
    let data: Row[] = table === 'media_assets' ? media : [];
    let provider = '';
    const write = (next: Row | Row[]) => {
      const rows = Array.isArray(next) ? next : [next];
      writes.push({ table, rows });
      data = rows.map((row, index) => ({ id: `${table}-${index + 1}`, ...row }));
      return builder;
    };
    const single = async () => {
      if (table === 'accounts') return { data: { linkedin_enabled: switchedOn, pinterest_enabled: switchedOn }, error: null };
      // Facebook and Instagram are connected and working throughout.
      if (table === 'social_connections' && (provider === 'facebook' || provider === 'instagram')) {
        const row = { id: `conn-${provider}`, status: 'active', access_token: 'token', metadata: { pageId: '1', igBusinessId: '2' } };
        return { data: row, error: null };
      }
      if (table === 'social_connections') {
        if (connectionLookupFails) return { data: null, error: { message: 'boom' } };
        const row = { id: 'conn-1', status: connection, platform_account_id: 'org-1', metadata: { defaultBoardId: board } };
        return { data: connection ? row : null, error: null };
      }
      if (table === 'token_vault') return { data: { id: 'token-1' }, error: null };
      if (table === 'link_in_bio_profiles') return { data: { website_url: website }, error: null };
      return { data: data[0] ?? null, error: null };
    };
    const builder = {
      select: () => builder,
      eq: (column: string, value: string) => {
        if (column === 'provider') provider = value;
        return builder;
      },
      in: () => builder,
      returns: () => builder,
      delete: () => builder,
      update: (next: Row) => {
        writes.push({ table: `${table}:update`, rows: [next] });
        // Answers with as many rows as the release should move.
        const made = writes.filter((write) => write.table === table).at(-1)!.rows;
        let platforms: unknown[] | null = null;
        let asked: string[] | null = null;
        const released = {
          eq: () => released,
          in: (column: string, wanted: string[]) => {
            if (column === 'platform') platforms = wanted;
            else asked = wanted;
            return released;
          },
          select: async () => ({
            data: asked
              ? asked.map((id) => ({ id }))
              : made.filter((row) => !platforms || platforms.includes((row as { platform?: unknown }).platform)),
            error: null,
          }),
        };
        return released;
      },
      insert: write,
      upsert: write,
      single,
      maybeSingle: single,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
    };
    return builder;
  };
  const rows = (table: string): Row[] => writes.filter((write) => write.table === table).flatMap((write) => write.rows);
  return { db: { from } as unknown as SupabaseClient, writes, rows, tables };
}

const IMAGE = { id: 'image-1', media_type: 'image' };
const SECOND = { id: 'image-2', media_type: 'image' };
const VIDEO = { id: 'video-1', media_type: 'video' };

function batch(
  platforms: Platform[],
  {
    mediaIds = [],
    placements,
    pin,
  }: { mediaIds?: string[]; placements?: Array<'feed' | 'story'>; pin?: Partial<NonNullable<PlatformCopy['pinterest']>> } = {},
) {
  return {
    contentType: 'instant_post' as const,
    brief: { title: 'Quiz night', prompt: 'Quiz on Monday', publishMode: 'schedule', platforms, ...(placements ? { placements } : {}) },
    selectedMediaIds: mediaIds,
    slotCopies: [
      {
        slotKey: 'slot-1',
        scheduledAt: '2099-01-05T11:00:00.000Z',
        label: 'Quiz',
        copy: {
          facebook: { body: 'Quiz on Monday.' },
          instagram: { body: 'Quiz on Monday.' },
          linkedin: { body: 'Quiz on Monday.' },
          pinterest: { body: 'Quiz on Monday.', title: 'Quiz night', ...pin },
        },
        mediaIds,
      },
    ],
    platforms,
    mode: 'schedule' as const,
  };
}

beforeEach(() => enqueueAndDispatch.mockReset());

describe('a LinkedIn or Pinterest post before the brand has connected', () => {
  it.each([
    ['linkedin', 'Connect LinkedIn before scheduling this post.'],
    ['pinterest', 'Connect Pinterest before scheduling this pin.'],
  ] as const)('writes nothing for %s with no connection, mixed list included', async (platform, message) => {
    const { db, writes } = recordingDb({ connection: null, media: [IMAGE] });

    const result = await scheduleContentBatch(db, 'acc-1', batch(['facebook', platform], { mediaIds: ['image-1'] }));

    expect(result).toEqual({ error: message });
    expect(writes).toEqual([]);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['linkedin', 'LinkedIn needs reconnecting before scheduling.'],
    ['pinterest', 'Pinterest needs reconnecting before scheduling.'],
  ] as const)('writes nothing for %s when the connection is not active', async (platform, message) => {
    const { db, writes } = recordingDb({ connection: 'needs_action', media: [IMAGE] });

    const result = await scheduleContentBatch(db, 'acc-1', batch([platform], { mediaIds: ['image-1'] }));

    expect(result).toEqual({ error: message });
    expect(writes).toEqual([]);
  });

  it.each(['linkedin', 'pinterest'] as const)('schedules %s with an active connection', async (platform) => {
    const { db, rows } = recordingDb({ media: [IMAGE] });

    const result = await scheduleContentBatch(db, 'acc-1', batch([platform], { mediaIds: ['image-1'] }));

    expect(result.success).toBe(true);
    expect(rows('content_items').map((row) => row.platform)).toEqual([platform]);
  });

  it('writes nothing when the connection cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, writes } = recordingDb({ connectionLookupFails: true });

    const result = await scheduleContentBatch(db, 'acc-1', batch(['linkedin']));

    expect(result.error).toContain('nothing was scheduled');
    expect(writes).toEqual([]);
    vi.restoreAllMocks();
  });

  it('asks only about the two connections for a Facebook and Instagram batch', async () => {
    const { db, tables } = recordingDb({ connection: null, media: [IMAGE] });

    const result = await scheduleContentBatch(db, 'acc-1', batch(['facebook', 'instagram'], { mediaIds: ['image-1'] }));

    expect(result.success).toBe(true);
    expect(tables).toEqual([
      'social_connections', 'social_connections', 'media_assets', 'content_items', 'content_variants', 'content_media_attachments',
      'content_items',
    ]);
  });
});

describe('story media with the default feed and story placements', () => {
  it('is not asked of a LinkedIn only post with no picture', async () => {
    const { db, rows } = recordingDb();

    const result = await scheduleContentBatch(db, 'acc-1', batch(['linkedin'], { placements: ['feed', 'story'] }));

    expect(result.success).toBe(true);
    expect(rows('content_items').map((row) => row.placement)).toEqual(['feed']);
  });

  it('is not asked for a story of a pin', async () => {
    const { db, rows } = recordingDb({ media: [IMAGE] });

    const result = await scheduleContentBatch(
      db,
      'acc-1',
      batch(['pinterest'], { mediaIds: ['image-1'], placements: ['feed', 'story'] }),
    );

    expect(result.success).toBe(true);
    expect(rows('content_items').map((row) => [row.platform, row.placement])).toEqual([['pinterest', 'feed']]);
  });

  it('is still asked when a Facebook story would be made', async () => {
    const { db, writes } = recordingDb();

    const result = await scheduleContentBatch(db, 'acc-1', batch(['facebook', 'linkedin'], { placements: ['feed', 'story'] }));

    expect(result.error).toContain('Stories require one processed image');
    expect(writes).toEqual([]);
  });
});

describe('media rules checked before anything is written', () => {
  it.each([
    ['LinkedIn with a video', 'linkedin', [VIDEO], 'LinkedIn posts can only carry images'],
    ['a pin with no image', 'pinterest', [], 'A pin needs an image'],
    ['a pin with a video', 'pinterest', [VIDEO], 'not a video'],
    ['a pin with two images', 'pinterest', [IMAGE, SECOND], 'A pin carries one image'],
  ] as const)('refuses %s', async (_label, platform, media, words) => {
    const { db, writes } = recordingDb({ media: [...media] });

    const result = await scheduleContentBatch(db, 'acc-1', batch([platform], { mediaIds: media.map((item) => item.id) }));

    expect(result.error).toContain(words);
    expect(writes).toEqual([]);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('refuses a Facebook carousel that is also going to Pinterest', async () => {
    const { db, writes } = recordingDb({ media: [IMAGE, SECOND] });

    const result = await scheduleContentBatch(
      db,
      'acc-1',
      batch(['facebook', 'pinterest'], { mediaIds: ['image-1', 'image-2'] }),
    );

    expect(result.error).toContain('A pin carries one image');
    expect(writes).toEqual([]);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });
});

describe('a pin whose post link is not https', () => {
  it('uses the website, as the wizard shows', async () => {
    const { db, rows } = recordingDb({ media: [IMAGE] });
    const input = batch(['pinterest'], { mediaIds: ['image-1'] });
    Object.assign(input.brief, { ctaLinks: { facebook: 'http://old.example.test' } });

    const result = await scheduleContentBatch(db, 'acc-1', input);

    expect(result.success).toBe(true);
    expect(rows('content_variants')[0]).toMatchObject({
      preview_data: expect.objectContaining({ pinLink: 'https://example.test' }),
    });
  });
});

describe('a pin', () => {
  const schedule = async (world: World, pin?: Partial<NonNullable<PlatformCopy['pinterest']>>) => {
    const db = recordingDb({ media: [IMAGE], ...world });
    const result = await scheduleContentBatch(db.db, 'acc-1', batch(['pinterest'], { mediaIds: ['image-1'], pin }));
    return { ...db, result };
  };

  it('is stored with its board and link filled in, and never given a publish job', async () => {
    const { result, rows, writes } = await schedule({});

    expect(result.success).toBe(true);
    expect(rows('content_items')[0]).toMatchObject({ platform: 'pinterest' });
    expect(rows('content_items:update')).toEqual([{ status: 'scheduled' }]);
    expect(rows('content_variants')[0]).toMatchObject({
      banner_enabled: false,
      preview_data: expect.objectContaining({ pinTitle: 'Quiz night', pinBoardId: '999', pinLink: 'https://example.test', pinAltText: '' }),
    });
    expect(writes.map((write) => write.table)).not.toContain('publish_jobs');
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it.each([
    ['no board anywhere', { board: null }, undefined, 'board'],
    ['no link anywhere', { website: null }, undefined, 'link'],
    ['a link the owner emptied', {}, { link: '' }, 'link'],
    ['a title over 100 characters', {}, { title: 'x'.repeat(101) }, 'title'],
    ['no description', {}, { body: '' }, 'description'],
  ])('writes nothing with %s', async (_label, world, pin, words) => {
    const { result, writes } = await schedule(world as World, pin);

    expect(result.error?.toLowerCase()).toContain(words);
    expect(writes).toEqual([]);
  });

  it('writes nothing for a brand with Pinterest switched off', async () => {
    const { result, writes } = await schedule({ switchedOn: false });

    expect(result.error).toBeTruthy();
    expect(writes).toEqual([]);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });
});
