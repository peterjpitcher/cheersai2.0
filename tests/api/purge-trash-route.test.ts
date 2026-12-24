import { beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/cron/purge-trash/route';

import { filteringDb } from '../helpers/filtering-db';

/** The nightly purge deletes for good, so anything it cannot check stops it. */

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => (state.db as ReturnType<typeof filteringDb>).client,
}));

const db = () => state.db as ReturnType<typeof filteringDb>;
const purge = (secret = 'mock-cron-secret') =>
  POST(
    new Request('https://app.test/api/cron/purge-trash', {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
    }),
  );

beforeEach(() => {
  state.db = filteringDb({
    content_items: [{ id: 'post-1', status: 'draft', deleted_at: '2020-01-01T00:00:00.000Z' }],
    publish_jobs: [],
    platform_send_jobs: [],
    gbp_posts: [],
  });
});

describe('purge-trash', () => {
  it('deletes an old draft from the Trash', async () => {
    const response = await purge();

    expect(await response.json()).toMatchObject({ deletedCount: 1 });
    expect(db().tables.content_items).toEqual([]);
  });

  it('deletes nothing for a caller without the secret', async () => {
    const response = await purge('wrong');

    expect(response.status).toBe(401);
    expect(db().tables.content_items).toHaveLength(1);
  });

  it.each([
    ['the Trash cannot be read', 'content_items', 'select'],
    ['the send jobs cannot be read', 'publish_jobs', 'select'],
    ['the LinkedIn and Pinterest sends cannot be read', 'platform_send_jobs', 'select'],
    ['the Google posts cannot be read', 'gbp_posts', 'select'],
    ['the delete fails', 'content_items', 'delete'],
  ] as const)('answers with an error, and keeps the post, when %s', async (_when, table, operation) => {
    db().fail({ table, operation });

    const response = await purge();

    expect(response.status).toBe(500);
    expect(db().tables.content_items).toHaveLength(1);
  });
});
