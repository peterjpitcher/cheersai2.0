/** The failed count and the failed list, across all the job tables. */

import { describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';

const auth = vi.hoisted(() => vi.fn());
const service = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: auth }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => service.client }));

import { getFailedPublishCount, listActiveFailedPosts } from '@/lib/planner/notifications';

const post = (id: string, platform: string, extra: Row = {}): Row => ({
  id, account_id: 'acc-1', platform, placement: 'feed', scheduled_for: null, status: 'failed', deleted_at: null,
  updated_at: '2026-12-24T10:00:00.000Z', ...extra,
});

function world(tables: Record<string, Row[]>) {
  const db = filteringDb(tables);
  service.client = db.client;
  auth.mockResolvedValue({ accountId: 'acc-1', supabase: db.client });
  return db;
}

describe('failed posts', () => {
  it('counts each of the five platforms once, and the list agrees', async () => {
    world({
      content_items: [
        post('fb', 'facebook'), post('ig', 'instagram'), post('li', 'linkedin'), post('pin', 'pinterest'),
        post('g', 'facebook', { status: 'posted' }),
        post('binned', 'facebook', { deleted_at: '2026-12-24T09:00:00.000Z' }),
        post('other', 'facebook', { account_id: 'acc-2' }),
      ],
      publish_jobs: [{ content_item_id: 'fb', account_id: 'acc-1', status: 'failed', last_error: 'No', resolved_at: null }],
      platform_send_jobs: [{ content_item_id: 'li', account_id: 'acc-1', state: 'failed', last_error: 'Refused' }],
      gbp_posts: [{ content_item_id: 'g', account_id: 'acc-1', state: 'failed', last_error: 'Refused' }],
    });

    const list = await listActiveFailedPosts();

    expect(list.map((item) => `${item.platform}:${item.id}`).sort()).toEqual(
      ['facebook:fb', 'google:g', 'instagram:ig', 'linkedin:li', 'pinterest:pin'],
    );
    expect(await getFailedPublishCount()).toBe(5);
  });

  it('leaves out a failure that was archived', async () => {
    world({
      content_items: [post('fb', 'facebook')],
      publish_jobs: [{ content_item_id: 'fb', account_id: 'acc-1', status: 'failed', resolved_at: '2026-12-24T09:00:00.000Z' }],
    });

    expect(await getFailedPublishCount()).toBe(0);
  });

  it('says so rather than showing none when a read fails', async () => {
    const db = world({ content_items: [post('fb', 'facebook')] });
    db.fail({ table: 'gbp_posts', operation: 'select' });

    await expect(listActiveFailedPosts()).rejects.toThrow('Failed posts could not be read');
  });
});
