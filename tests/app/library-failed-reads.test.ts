import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../helpers/filtering-db';

/** A read that failed is a failure: it must not be saved over, or taken for "nothing there". */
const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ accountId: 'acc-1', supabase: state.client }) }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));

import { backfillMediaAspectClass, updateMediaAsset } from '@/app/(app)/library/actions';
import { loadMediaAssetSummary } from '@/lib/library/summary';

function seed() {
  const db = filteringDb({
    media_assets: [{ id: 'a1', account_id: 'acc-1', tags: ['Tournament'], file_name: 'a.png', media_type: 'image', processed_status: 'ready', storage_path: 'acc-1/a1/a.png' }],
  });
  state.client = db.client;
  return db;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('library reads that fail', () => {
  it('saves nothing when the tags a picture already has cannot be read', async () => {
    const db = seed();
    db.fail({ table: 'media_assets', operation: 'select' });

    await expect(updateMediaAsset({ assetId: 'a1', tags: ['new'] })).rejects.toThrow('Could not read');
    expect(db.tables.media_assets![0]!.tags).toEqual(['Tournament']);
  });

  it('does not report nothing to do when the picture list cannot be read', async () => {
    const db = seed();
    db.fail({ table: 'media_assets', operation: 'select' });

    await expect(backfillMediaAspectClass()).rejects.toThrow('Could not read');
  });

  it('does not report a picture as missing when it cannot be read', async () => {
    const db = seed();
    db.fail({ table: 'media_assets', operation: 'select' });

    await expect(loadMediaAssetSummary(db.client as never, 'acc-1', 'a1')).rejects.toThrow('Could not read');
  });
});
