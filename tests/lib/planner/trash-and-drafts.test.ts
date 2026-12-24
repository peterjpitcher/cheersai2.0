import { describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';

vi.mock('@/lib/media/resolve-thumbnails', () => ({ resolveThumbnails: async () => new Map() }));

import { loadDrafts, loadTrash } from '@/lib/planner/trash';

const row = (id: string, overrides: Row = {}): Row => ({
  id,
  account_id: 'acc-1',
  status: 'scheduled',
  title: null,
  platform: 'facebook',
  placement: 'feed',
  scheduled_for: '2026-10-20T11:00:00.000Z',
  deleted_at: '2026-10-24T11:00:00.000Z',
  updated_at: '2026-10-24T11:00:00.000Z',
  body_draft: null,
  prompt_context: null,
  campaigns: null,
  content_variants: { body: `${id} words\nmore` },
  ...overrides,
});

const seed = (items: Row[]) =>
  filteringDb({
    content_items: items,
    publish_jobs: [{ content_item_id: 'sent-by-job', status: 'succeeded', error_code: null }],
    platform_send_jobs: [],
    gbp_posts: [],
  });

describe('loadTrash', () => {
  it('lists this brand only, and marks posts that went out as never removed', async () => {
    const db = seed([
      row('removed'),
      row('posted', { status: 'posted' }),
      row('sent-by-job'),
      row('live', { deleted_at: null }),
      row('other', { account_id: 'acc-2' }),
    ]);

    const { items } = await loadTrash(db.client as never, 'acc-1');

    expect(items.map((item) => [item.id, item.sent])).toEqual([
      ['removed', false],
      ['posted', true],
      ['sent-by-job', true],
    ]);
    // 24 October is in summer time, seven days later is not: the day still holds.
    expect(items[0]).toMatchObject({ title: 'removed words', keptUntil: '2026-10-31T11:00:00.000Z' });
    expect(items[1]!.keptUntil).toBeNull();
  });

  it('lists a removed draft that never reached a platform', async () => {
    const db = seed([row('wizard', { status: 'draft', platform: null, scheduled_for: null })]);

    const { items } = await loadTrash(db.client as never, 'acc-1');

    expect(items).toEqual([expect.objectContaining({ id: 'wizard', platform: null, sent: false })]);
  });

  it.each(['content_items', 'publish_jobs'])('fails, never answers an empty list, when %s cannot be read', async (table) => {
    const db = seed([row('removed')]);
    db.fail({ table, operation: 'select', times: 5 });

    await expect(loadTrash(db.client as never, 'acc-1')).rejects.toBeTruthy();
  });
});

describe('loadDrafts', () => {
  it('names a wizard draft from its brief and says it is unfinished', async () => {
    const db = seed([
      row('wizard', {
        status: 'draft',
        platform: null,
        deleted_at: null,
        scheduled_for: null,
        content_variants: null,
        body_draft: { step: 2, brief: { title: 'Quiz night' } },
      }),
    ]);

    const { items } = await loadDrafts(db.client as never, 'acc-1');

    expect(items).toEqual([expect.objectContaining({ id: 'wizard', title: 'Quiz night', unfinished: true })]);
  });

  it('fails when the drafts cannot be read', async () => {
    const db = seed([]);
    db.fail({ table: 'content_items', operation: 'select' });

    await expect(loadDrafts(db.client as never, 'acc-1')).rejects.toBeTruthy();
  });
});
