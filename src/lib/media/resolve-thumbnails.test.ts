import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../../tests/helpers/filtering-db';

const state = vi.hoisted(() => ({ db: null as unknown, signFails: false, noService: false }));

const storage = {
  from: () => ({
    createSignedUrls: async (paths: string[]) =>
      state.signFails
        ? { data: null, error: new Error('down') }
        : { data: paths.map((path) => ({ path, signedUrl: `signed:${path}`, error: null })), error: null },
  }),
};
const client = () => ({ from: (state.db as ReturnType<typeof filteringDb>).client.from, storage });

vi.mock('@/lib/supabase/server', () => ({ createServerSupabaseClient: async () => client() }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => (state.noService ? null : client()),
}));

import { forgetSignedLinks } from '@/lib/library/sign';
import { resolveThumbnails } from '@/lib/media/resolve-thumbnails';

const asset = (id: string, derived: Record<string, string> = {}, accountId = 'acc-1'): Row => ({
  id,
  account_id: accountId,
  storage_path: `uploads/${id}.jpg`,
  derived_variants: derived,
});

function use(tables: Record<string, Row[]>) {
  const db = filteringDb(tables);
  state.db = db;
  return db;
}
const resolve = (ids: string[], placementByContentId?: Record<string, 'feed' | 'story'>) =>
  resolveThumbnails(ids, { accountId: 'acc-1', placementByContentId });

beforeEach(() => {
  state.signFails = false;
  state.noService = false;
  forgetSignedLinks();
});

describe('post thumbnails', () => {
  it('show the picture that will be sent, even where an old attachment names another', async () => {
    use({
      content_variants: [{ content_item_id: 'c-1', media_ids: ['sent'] }],
      content_media_attachments: [{ content_item_id: 'c-1', media_id: 'old', position: 0 }],
      media_assets: [asset('sent'), asset('old')],
    });

    expect((await resolve(['c-1'])).get('c-1')).toBe('signed:uploads/sent.jpg');
  });

  it('show the first picture chosen for a draft that has no wording yet', async () => {
    use({
      content_items: [{ id: 'd-1', account_id: 'acc-1', body_draft: { selectedMediaIds: ['picked', 'second'] } }],
      media_assets: [asset('picked'), asset('second')],
    });

    expect((await resolve(['d-1'])).get('d-1')).toBe('signed:uploads/picked.jpg');
  });

  it('use the small picture in the feed and keep the 9:16 crop for a story', async () => {
    use({
      content_variants: [
        { content_item_id: 'feed', media_ids: ['a'] },
        { content_item_id: 'story', media_ids: ['a'] },
      ],
      media_assets: [asset('a', { thumb: 'derived/a/thumb.jpg', story: 'derived/a/story.jpg' })],
    });

    const result = await resolve(['feed', 'story'], { feed: 'feed', story: 'story' });

    expect(result.get('feed')).toBe('signed:derived/a/thumb.jpg');
    expect(result.get('story')).toBe('signed:derived/a/story.jpg');
  });

  it("never sign another brand's picture", async () => {
    use({
      content_variants: [{ content_item_id: 'c-1', media_ids: ['foreign'] }],
      media_assets: [asset('foreign', {}, 'acc-2')],
    });

    expect((await resolve(['c-1'])).size).toBe(0);
  });

  it('are left out, not wrong, when links cannot be signed or there is no brand or service', async () => {
    use({ content_variants: [{ content_item_id: 'c-1', media_ids: ['a'] }], media_assets: [asset('a')] });
    state.signFails = true;
    expect((await resolve(['c-1'])).size).toBe(0);
    state.signFails = false;
    expect((await resolveThumbnails(['c-1'], { accountId: '' })).size).toBe(0);
    state.noService = true;
    expect((await resolve(['c-1'])).size).toBe(0);
  });
});
