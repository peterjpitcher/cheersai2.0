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
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (state.db as ReturnType<typeof filteringDb>).client.from,
    storage: {
      from: () => ({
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

  it.each([
    ['this brand', 'account-1'],
    ['another brand', 'account-2'],
  ])('keeps the files of a picture saved for %s', async (_name, owner) => {
    use([{ id: ASSET, account_id: owner }]);

    expect(await discardMediaUpload({ assetId: ASSET, storagePath: PATH })).toEqual({ removed: false });
    expect(state.removed).toEqual([]);
  });

  it('keeps everything when it cannot check', async () => {
    use().fail({ table: 'media_assets', operation: 'select' });

    expect(await discardMediaUpload({ assetId: ASSET, storagePath: PATH })).toEqual({ removed: false });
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
