import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prepareMediaForPosts } from '@/app/(app)/library/actions';
import { attachMediaToContent } from '@/app/actions/media';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** Any picture in the library can go on a post, however it got there. */

const state = vi.hoisted(() => ({ db: null as unknown }));
const client = () => ({ from: (state.db as ReturnType<typeof filteringDb>).client.from });

vi.mock('@/lib/billing/entitlement-server', () => ({
  requireEntitledContext: async () => ({ accountId: 'account-1', features: {}, supabase: client() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => client() }));

const PICTURE = '11111111-1111-4111-8111-111111111111';
const asset = (accountId = 'account-1'): Row => ({
  id: PICTURE,
  account_id: accountId,
  file_name: 'poster.png',
  storage_path: 'tournaments/t1/poster.png',
  mime_type: 'image/png',
  size_bytes: 10,
  tags: [],
});

function use(tables: Record<string, Row[]> = {}) {
  const db = filteringDb({
    content_items: [{ id: 'c-1', account_id: 'account-1', status: 'draft', deleted_at: null }],
    media_assets: [asset()],
    media_library: [],
    content_media_attachments: [],
    ...tables,
  });
  state.db = db;
  return db;
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));

describe('a picture with no library copy', () => {
  it('can be attached from the create wizard', async () => {
    const db = use();

    expect(await attachMediaToContent('c-1', [PICTURE])).toEqual({ success: true });
    expect(db.tables.media_library).toEqual([
      expect.objectContaining({ id: PICTURE, account_id: 'account-1', file_url: 'tournaments/t1/poster.png' }),
    ]);
    expect(db.tables.content_media_attachments).toEqual([
      expect.objectContaining({ content_item_id: 'c-1', media_id: PICTURE, position: 0 }),
    ]);
  });

  it('is made ready before the post editor saves it', async () => {
    const db = use();

    expect(await prepareMediaForPosts({ assetIds: [PICTURE] })).toEqual({ success: true });
    expect(db.tables.media_library).toHaveLength(1);
  });

  it("refuses another brand's picture and copies nothing", async () => {
    const db = use({ media_assets: [asset('account-2')] });

    expect((await attachMediaToContent('c-1', [PICTURE])).error).toBeTruthy();
    expect((await prepareMediaForPosts({ assetIds: [PICTURE] })).error).toBeTruthy();
    expect(db.tables.media_library).toEqual([]);
  });

  it('says so when the copy cannot be made', async () => {
    const db = use();
    db.fail({ table: 'media_library', operation: 'insert', times: 2 });

    expect((await attachMediaToContent('c-1', [PICTURE])).error).toBeTruthy();
    expect((await prepareMediaForPosts({ assetIds: [PICTURE] })).error).toBeTruthy();
  });
});
