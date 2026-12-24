import { beforeEach, describe, expect, it, vi } from 'vitest';

import { discardMediaUpload } from '@/app/(app)/library/actions';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** The files of an upload that was never saved are removed; a saved picture's never are. */

const ASSET = '11111111-1111-4111-8111-111111111111';
const PATH = `account-1/${ASSET}/menu.jpg`;

const state = vi.hoisted(() => ({ db: null as unknown, removed: [] as string[] }));

vi.mock('@/lib/billing/entitlement-server', () => ({
  requireEntitledContext: async () => ({ accountId: 'account-1', features: {} }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), unstable_cache: (run: () => unknown) => run }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (state.db as ReturnType<typeof filteringDb>).client.from,
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => ({
          data: paths.map((path) => ({ path, signedUrl: `https://files.test/${path}` })),
          error: null,
        }),
        remove: async (paths: string[]) => {
          state.removed.push(...paths);
          return { error: null };
        },
      }),
    },
  }),
}));

const use = (assets: Row[] = [], libraryRows: Row[] = []) => {
  const db = filteringDb({ media_assets: assets, media_library: libraryRows });
  state.db = db;
  return db;
};

beforeEach(() => {
  state.removed = [];
});

describe('discarding an unsaved upload', () => {
  it('removes the original and every size made from it', async () => {
    use();

    expect(await discardMediaUpload({ assetId: ASSET, storagePath: PATH })).toEqual({ removed: true });
    expect(state.removed).toContain(PATH);
    expect(state.removed).toContain(`derived/${ASSET}/story.jpg`);
    expect(state.removed).toContain(`derived/${ASSET}/thumb.jpg`);
  });

  it('keeps the files of a picture saved for this brand, and hands the picture back', async () => {
    use([{ id: ASSET, account_id: 'account-1', storage_path: PATH, file_name: 'menu.jpg', media_type: 'image' }]);

    const result = await discardMediaUpload({ assetId: ASSET, storagePath: PATH });

    expect(result).toMatchObject({ removed: false, saved: { id: ASSET, fileName: 'menu.jpg' } });
    expect(state.removed).toEqual([]);
  });

  it('keeps the files of a picture saved for another brand, and says nothing about it', async () => {
    use([{ id: ASSET, account_id: 'account-2', storage_path: PATH }]);

    expect(await discardMediaUpload({ assetId: ASSET, storagePath: PATH })).toEqual({ removed: false });
    expect(state.removed).toEqual([]);
  });

  it('keeps everything, and says it cannot tell, when it cannot check', async () => {
    use().fail({ table: 'media_assets', operation: 'select' });

    expect(await discardMediaUpload({ assetId: ASSET, storagePath: PATH })).toEqual({ removed: false, unsure: true });
    expect(state.removed).toEqual([]);
  });

  it('refuses a path outside this brand', async () => {
    use();

    expect(await discardMediaUpload({ assetId: ASSET, storagePath: `account-2/${ASSET}/menu.jpg` })).toEqual({
      removed: false,
    });
    expect(state.removed).toEqual([]);
  });
});
