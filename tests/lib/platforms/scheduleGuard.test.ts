import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleContentBatch } from '@/lib/content/schedule-batch';
import type { Platform } from '@/types/content';

/**
 * The database accepts 'linkedin' and 'pinterest', and the platform list comes
 * from the client, so scheduling has to drop them itself.
 */

const enqueueAndDispatch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch }));

type Row = Record<string, unknown>;

/** A database that accepts every write and records it. */
function recordingDb(): { db: SupabaseClient; writes: Array<{ table: string; rows: Row[] }> } {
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
      insert: write,
      upsert: write,
      single: async () => ({ data: data[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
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
