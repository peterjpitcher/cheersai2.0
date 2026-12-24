import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bulkDeleteMediaAssets, finaliseMediaUpload, requestMediaUpload } from '@/app/(app)/library/actions';
import { MAX_UPLOAD_BYTES, validateMediaFile } from '@/lib/media/upload';

const state = vi.hoisted(() => ({
  bucketChanges: 0,
  signed: 0,
  deleted: 0,
  failing: null as string | null,
}));

vi.mock('@/lib/billing/entitlement-server', () => ({
  requireEntitledContext: async () => ({ accountId: 'account-1', features: {} }),
}));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ accountId: 'account-1' }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      const result = () =>
        state.failing === table
          ? { data: null, error: { message: 'connection lost' } }
          : {
              data: table === 'media_assets' ? { id: 'asset-1', storage_path: 'account-1/asset-1/a.jpg', file_name: 'a.jpg' } : null,
              error: null,
            };
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        contains: () => builder,
        limit: () => builder,
        delete: () => {
          state.deleted += 1;
          return builder;
        },
        throwOnError: async () => ({ error: null }),
        maybeSingle: async () => result(),
      };
      return builder;
    },
    storage: {
      getBucket: async () => ({ data: { name: 'media' }, error: null }),
      updateBucket: async () => {
        state.bucketChanges += 1;
        return { error: null };
      },
      from: () => ({
        createSignedUploadUrl: async (path: string) => {
          state.signed += 1;
          return { data: { signedUrl: `https://upload.test/${path}` }, error: null };
        },
        remove: async () => ({ error: null }),
      }),
    },
  }),
}));

beforeEach(() => {
  state.bucketChanges = 0;
  state.signed = 0;
  state.deleted = 0;
  state.failing = null;
});

describe('the upload limit', () => {
  it('is 5 MB, images only, and the message says so', () => {
    expect(MAX_UPLOAD_BYTES).toBe(5_242_880);
    expect(validateMediaFile({ size: MAX_UPLOAD_BYTES, type: 'image/jpeg' })).toBeNull();
    expect(validateMediaFile({ size: MAX_UPLOAD_BYTES + 1, type: 'image/jpeg' })?.message).toContain('5 MB');
    expect(validateMediaFile({ size: 10, type: 'video/mp4' })?.code).toBe('INVALID_TYPE');
  });

  it.each([
    ['a file over the limit', 'image/jpeg', MAX_UPLOAD_BYTES + 1],
    ['a video', 'video/mp4', 10],
  ])('is refused by the server for %s', async (_case, mimeType, size) => {
    await expect(requestMediaUpload({ fileName: 'a', mimeType, size })).resolves.toEqual({
      error: expect.stringContaining('Only images up to 5 MB'),
    });
    await expect(
      finaliseMediaUpload({
        assetId: '11111111-1111-4111-8111-111111111111',
        fileName: 'a',
        mimeType,
        size,
        storagePath: 'account-1/11111111-1111-4111-8111-111111111111/a',
      }),
    ).resolves.toEqual({ error: expect.stringContaining('could not be saved') });
    expect(state.signed).toBe(0);
  });

  it('is not rewritten on the storage bucket by an upload', async () => {
    await requestMediaUpload({ fileName: 'menu.jpg', mimeType: 'image/jpeg', size: 10 });

    expect(state.bucketChanges).toBe(0);
  });
});

describe('deleting when the "in use" check fails', () => {
  it.each(['campaigns', 'content_variants'])('keeps the image when %s cannot be read', async (table) => {
    state.failing = table;

    const result = await bulkDeleteMediaAssets({ assetIds: ['asset-1'] });

    expect(result.deleted).toEqual([]);
    expect(result.errors[0]?.message).toContain('could not check whether this image is in use');
    expect(state.deleted).toBe(0);
  });
});
