import { beforeEach, describe, expect, it, vi } from 'vitest';

import { finaliseMediaUpload } from '@/app/(app)/library/actions';

import { filteringDb } from '../helpers/filtering-db';

/** A picture is only recorded while its files are still there. */

const ASSET = '11111111-1111-4111-8111-111111111111';
const PATH = `account-1/${ASSET}/menu.jpg`;
const STORY = `derived/${ASSET}/story.jpg`;

const state = vi.hoisted(() => ({ db: null as unknown, files: new Set<string>(), checkFails: false }));

vi.mock('@/lib/billing/entitlement-server', () => ({
  requireEntitledContext: async () => ({ accountId: 'account-1', features: {} }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), unstable_cache: (run: () => unknown) => run }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (state.db as ReturnType<typeof filteringDb>).client.from,
    storage: {
      from: () => ({
        exists: async (path: string) => {
          if (state.checkFails) throw new Error('storage down');
          return { data: state.files.has(path), error: null };
        },
        createSignedUrls: async (paths: string[]) => ({
          data: paths.map((path) => ({ path, signedUrl: `https://files.test/${path}` })),
          error: null,
        }),
      }),
    },
  }),
}));

const db = () => state.db as ReturnType<typeof filteringDb>;
const save = () =>
  finaliseMediaUpload({
    assetId: ASSET,
    fileName: 'menu.jpg',
    mimeType: 'image/jpeg',
    size: 10,
    storagePath: PATH,
    derivedVariants: { story: STORY },
  });
const refused = { error: expect.stringContaining('could not be saved') };

beforeEach(() => {
  state.db = filteringDb({ media_assets: [], media_library: [] });
  state.files = new Set([PATH, STORY]);
  state.checkFails = false;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('saving an upload', () => {
  it('records it when the files are there', async () => {
    expect(await save()).toMatchObject({ id: ASSET });
    expect(db().tables.media_assets).toHaveLength(1);
  });

  it.each([
    ['the picture', PATH],
    ['the story size', STORY],
  ])('refuses, and leaves no row, when %s has been removed', async (_name, gone) => {
    state.files.delete(gone);

    expect(await save()).toEqual(refused);
    expect(db().tables.media_assets).toEqual([]);
    expect(db().tables.media_library).toEqual([]);
  });

  it('refuses, and leaves no row, when the files cannot be checked', async () => {
    state.checkFails = true;

    expect(await save()).toEqual(refused);
    expect(db().tables.media_assets).toEqual([]);
  });

  it('never removes a picture that was already saved', async () => {
    await save();
    state.files.clear();

    expect(await save()).toEqual(refused);
    expect(db().tables.media_assets).toHaveLength(1);
  });

  it('never reports success when the database refuses the row', async () => {
    db().fail({ table: 'media_assets', operation: 'insert' });

    await expect(save()).rejects.toThrow();
    expect(db().tables.media_assets).toEqual([]);
  });
});
