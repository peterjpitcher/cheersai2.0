import { beforeEach, describe, expect, it, vi } from 'vitest';

import { finaliseMediaUpload, requestMediaUpload } from '@/app/(app)/library/actions';
import { unwrapRefusal } from '@/lib/errors/owner-message';

/** The pin size is issued and recorded only for a brand with Pinterest. */

const state = vi.hoisted(() => ({
  pinterest: false,
  pinSignFails: false,
  signed: [] as string[],
  saved: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/billing/entitlement-server', () => ({
  requireEntitledContext: async () => ({ accountId: 'account-1', features: { pinterest: state.pinterest } }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data: null, error: null }),
      insert: async (row: Record<string, unknown>) => {
        state.saved.push(row);
        return { error: null };
      },
    };
    return {
      from: () => builder,
      storage: {
        getBucket: async () => ({ data: { name: 'media' }, error: null }),
        updateBucket: async () => ({ error: null }),
        from: () => ({
          exists: async () => ({ data: true, error: null }),
          createSignedUploadUrl: async (path: string) => {
            state.signed.push(path.split('/').pop() as string);
            return state.pinSignFails && path.endsWith('pin.jpg')
              ? { data: null, error: new Error('no') }
              : { data: { signedUrl: `https://upload.test/${path}` }, error: null };
          },
        }),
      },
    };
  },
}));

beforeEach(() => {
  state.pinterest = false;
  state.pinSignFails = false;
  state.signed = [];
  state.saved = [];
});

const request = async () => unwrapRefusal(await requestMediaUpload({ fileName: 'menu.jpg', mimeType: 'image/jpeg', size: 10 }));
const finalise = () =>
  finaliseMediaUpload({
    assetId: '11111111-1111-4111-8111-111111111111',
    fileName: 'menu.jpg',
    mimeType: 'image/jpeg',
    size: 10,
    storagePath: 'account-1/11111111-1111-4111-8111-111111111111/menu.jpg',
    derivedVariants: { story: 'derived/11111111-1111-4111-8111-111111111111/story.jpg', pin: 'derived/11111111-1111-4111-8111-111111111111/pin.jpg' },
  });

describe('a brand without Pinterest', () => {
  it('is given the three standard upload links and no pin link', async () => {
    const result = await request();

    expect(Object.keys(result.derivativeUploadUrls ?? {}).sort()).toEqual(['landscape', 'square', 'story', 'thumb']);
    expect(state.signed.sort()).toEqual(['landscape.jpg', 'menu.jpg', 'square.jpg', 'story.jpg', 'thumb.jpg']);
  });

  it('cannot record a pin size', async () => {
    await finalise();

    expect(state.saved[0]?.derived_variants).toEqual({
      original: 'account-1/11111111-1111-4111-8111-111111111111/menu.jpg',
      story: 'derived/11111111-1111-4111-8111-111111111111/story.jpg',
    });
  });
});

describe('a brand with Pinterest', () => {
  beforeEach(() => {
    state.pinterest = true;
  });

  it('is also given a pin link, and records the pin', async () => {
    const result = await request();
    await finalise();

    expect(Object.keys(result.derivativeUploadUrls ?? {}).sort()).toEqual(['landscape', 'pin', 'square', 'story', 'thumb']);
    expect(state.saved[0]?.derived_variants).toMatchObject({ pin: 'derived/11111111-1111-4111-8111-111111111111/pin.jpg' });
  });

  it('keeps the other links when the pin link cannot be made', async () => {
    state.pinSignFails = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await request();

    expect(Object.keys(result.derivativeUploadUrls ?? {}).sort()).toEqual(['landscape', 'square', 'story', 'thumb']);
  });
});
