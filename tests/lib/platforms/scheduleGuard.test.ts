import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { scheduleContentBatch } from '@/lib/content/schedule-batch';
import type { Platform } from '@/types/content';

/**
 * The database accepts 'linkedin' and 'pinterest', and the platform list comes
 * from the client, so scheduling has to refuse them itself.
 */

vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));

function untouchedDb(): { db: SupabaseClient; from: ReturnType<typeof vi.fn> } {
  const from = vi.fn(() => {
    throw new Error('nothing may be read or written');
  });
  return { db: { from } as unknown as SupabaseClient, from };
}

describe('scheduling a platform that cannot be published', () => {
  it.each([['linkedin'], ['pinterest']] as Platform[][])('writes nothing for %s', async (platform) => {
    const { db, from } = untouchedDb();

    const result = await scheduleContentBatch(db, 'acc-1', {
      contentType: 'instant_post',
      brief: { title: 'Quiz night', prompt: 'Quiz on Monday', platforms: ['facebook'] },
      selectedMediaIds: [],
      slotCopies: [],
      platforms: [platform],
      mode: 'queue_now',
    });

    expect(result.error).toBeTruthy();
    expect(result.success).toBeUndefined();
    expect(from).not.toHaveBeenCalled();
  });
});
