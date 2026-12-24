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

  it('counts Google posts that need the owner, and drops them once dealt with', async () => {
    const google = (id: string, extra: Row): Row => ({
      content_item_id: id, account_id: 'acc-1', google_state: null, hold_reason: null, last_error: null, ...extra,
    });
    world({
      content_items: ['lost', 'late', 'rejected', 'dismissed', 'dismissed-rejected', 'live'].map((id) => post(id, 'facebook', { status: 'posted' })),
      gbp_posts: [
        google('lost', { state: 'uncertain' }),
        google('late', { state: 'skipped', hold_reason: 'too_late' }),
        google('rejected', { state: 'sent', google_state: 'REJECTED' }),
        google('dismissed', { state: 'skipped', hold_reason: 'skipped_by_person' }),
        google('dismissed-rejected', { state: 'sent', google_state: 'REJECTED', hold_reason: 'skipped_by_person' }),
        google('live', { state: 'sent', google_state: 'LIVE' }),
      ],
    });

    expect((await listActiveFailedPosts()).map((item) => item.id).sort()).toEqual(['late', 'lost', 'rejected']);
  });

  it('counts past the first thousand rows', async () => {
    const ids = Array.from({ length: 1200 }, (_, index) => `p-${String(index).padStart(4, '0')}`);
    world({
      content_items: ids.map((id) => post(id, 'facebook')),
      publish_jobs: ids.map((id) => ({ content_item_id: id, account_id: 'acc-1', status: 'failed', resolved_at: null })),
    });

    expect((await listActiveFailedPosts(2000)).length).toBe(1200);
  });

  it('says it could not check when a table or column is missing', async () => {
    const db = world({ content_items: [post('fb', 'facebook')] });
    db.fail({ table: 'gbp_posts', operation: 'select', code: '42703' });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(listActiveFailedPosts()).rejects.toThrow('Failed posts could not be read');
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('says so rather than showing none when a read fails', async () => {
    const db = world({ content_items: [post('fb', 'facebook')] });
    db.fail({ table: 'gbp_posts', operation: 'select' });

    await expect(listActiveFailedPosts()).rejects.toThrow('Failed posts could not be read');
  });
});
