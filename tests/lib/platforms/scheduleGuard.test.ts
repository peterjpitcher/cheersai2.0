import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleContentBatch } from '@/lib/content/schedule-batch';
import type { Platform } from '@/types/content';

/**
 * The database accepts 'linkedin' and 'pinterest', and the platform list comes
 * from the client, so scheduling has to drop them itself.
 */

const enqueueAndDispatch = vi.hoisted(() => vi.fn());
// These tests are about the posts themselves; the connection check has its own.
vi.mock('@/lib/publishing/preflight', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/publishing/preflight')>()),
  getMetaConnectionIssues: async () => [],
}));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch }));

type Row = Record<string, unknown>;

/** A database that accepts every write and records it. */
function recordingDb({ linkedIn = false } = {}): { db: SupabaseClient; writes: Array<{ table: string; rows: Row[] }> } {
  const writes: Array<{ table: string; rows: Row[] }> = [];
  const from = (table: string) => {
    let data: Row[] = [];
    const write = (next: Row | Row[]) => {
      const rows = Array.isArray(next) ? next : [next];
      writes.push({ table, rows });
      data = rows.map((row, index) => ({ id: `${table}-${index + 1}`, ...row }));
      return builder;
    };
    const builder = {
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      returns: () => builder,
      delete: () => builder,
      // The batch is released with an update once everything is written.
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
      single: async () => ({ data: data[0] ?? null, error: null }),
      maybeSingle: async () => {
        if (table === 'accounts') return { data: { linkedin_enabled: linkedIn }, error: null };
        // A switched-on brand here is also connected.
        if (table === 'social_connections') {
          return { data: { id: 'conn-1', status: 'active', platform_account_id: 'org-1' }, error: null };
        }
        if (table === 'token_vault') return { data: { id: 'token-1' }, error: null };
        return { data: data[0] ?? null, error: null };
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
    };
    return builder;
  };
  return { db: { from } as unknown as SupabaseClient, writes };
}

/** A feed post that would be scheduled, with copy the caller invented for LinkedIn too. */
function batch(platforms: Platform[]) {
  return {
    contentType: 'instant_post' as const,
    brief: { title: 'Quiz night', prompt: 'Quiz on Monday', platforms: ['facebook'], publishMode: 'now' },
    selectedMediaIds: [],
    slotCopies: [
      {
        slotKey: 'slot-1',
        scheduledAt: '2099-01-05T11:00:00.000Z',
        label: 'Quiz',
        copy: { facebook: { body: 'Quiz on Monday.' }, instagram: { body: 'Quiz on Monday.' } },
        mediaIds: [],
      },
    ],
    platforms,
    mode: 'queue_now' as const,
  };
}

describe('scheduling a platform that cannot be published', () => {
  beforeEach(() => enqueueAndDispatch.mockReset());

  it.each([['linkedin'], ['pinterest']] as Platform[][])('writes nothing for %s', async (platform) => {
    const { db, writes } = recordingDb();

    const result = await scheduleContentBatch(db, 'acc-1', batch([platform]));

    expect(result.error).toBeTruthy();
    expect(writes).toEqual([]);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('schedules only the Facebook post from a mixed list', async () => {
    const { db, writes } = recordingDb();

    const result = await scheduleContentBatch(db, 'acc-1', batch(['facebook', 'linkedin']));

    expect(result.success).toBe(true);
    const posts = writes.filter((write) => write.table === 'content_items').flatMap((write) => write.rows);
    expect(posts.map((row) => row.platform)).toEqual(['facebook']);
    expect(enqueueAndDispatch.mock.calls.map(([job]) => (job as { platform: string }).platform)).toEqual(['facebook']);
  });
});

describe('scheduling LinkedIn for a switched-on brand', () => {
  beforeEach(() => enqueueAndDispatch.mockReset());

  function linkedInBatch(platforms: Platform[]) {
    const input = batch(platforms);
    // As writeCopy returns a LinkedIn only post: empty Facebook and Instagram bodies.
    input.slotCopies[0].copy = {
      facebook: { body: '' },
      instagram: { body: '' },
      ...{ linkedin: { body: 'We built a new website.', hashtags: ['#Web'] } },
    };
    return input;
  }

  it('writes a scheduled post with no publish job, also for publish now', async () => {
    const { db, writes } = recordingDb({ linkedIn: true });

    const result = await scheduleContentBatch(db, 'acc-1', linkedInBatch(['linkedin']));

    expect(result.success).toBe(true);
    const [post] = writes.find((write) => write.table === 'content_items')?.rows ?? [];
    expect(post).toMatchObject({ platform: 'linkedin', scheduled_for: '2099-01-05T11:00:00.000Z' });
    expect(writes.find((write) => write.table === 'content_items:update')?.rows).toEqual([{ status: 'scheduled' }]);
    const [variant] = writes.find((write) => write.table === 'content_variants')?.rows ?? [];
    expect(variant).toMatchObject({ body: 'We built a new website.\n\n#Web', banner_enabled: false });
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
    expect(writes.map((write) => write.table)).not.toContain('publish_jobs');
  });

  it('gives a post with no time the present time, so the sender can take it', async () => {
    const { db, writes } = recordingDb({ linkedIn: true });
    const input = linkedInBatch(['linkedin']);
    input.slotCopies[0].scheduledAt = null as unknown as string;

    await scheduleContentBatch(db, 'acc-1', input);

    const [post] = writes.find((write) => write.table === 'content_items')?.rows ?? [];
    expect(writes.find((write) => write.table === 'content_items:update')?.rows).toEqual([{ status: 'scheduled' }]);
    expect(typeof post?.scheduled_for).toBe('string');
  });

  it.each([
    ['no LinkedIn copy', undefined],
    ['a blank body with hashtags', { body: '  ', hashtags: ['#Web'] }],
    ['an emptied caption', { body: 'We built a new website.', publishBodyOverride: '' }],
  ])('writes nothing at all for %s', async (_label, copy) => {
    const { db, writes } = recordingDb({ linkedIn: true });
    const input = linkedInBatch(['facebook', 'linkedin']);
    Object.assign(input.slotCopies[0].copy, { facebook: { body: 'Quiz on Monday.' }, linkedin: copy });

    const result = await scheduleContentBatch(db, 'acc-1', input);

    expect(result.error).toContain('LinkedIn post has no words');
    expect(writes).toEqual([]);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('queues only the Facebook post from a mixed list', async () => {
    const { db } = recordingDb({ linkedIn: true });

    const input = linkedInBatch(['facebook', 'linkedin']);
    Object.assign(input.slotCopies[0].copy, { facebook: { body: 'Quiz on Monday.' } });
    await scheduleContentBatch(db, 'acc-1', input);

    expect(enqueueAndDispatch.mock.calls.map(([job]) => (job as { platform: string }).platform)).toEqual(['facebook']);
  });
});
