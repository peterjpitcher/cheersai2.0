import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** A picture is deleted only when nothing needs it, and the rows go before the files. */

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));

import { bulkDeleteMediaAssets, deleteMediaAsset, unhideMediaAssets } from '@/app/(app)/library/actions';

const ASSET = 'asset-1';
const post = (status: string): Row => ({ account_id: 'acc-1', status });

function seed(extra: Record<string, Row[]> = {}) {
  const db = filteringDb({
    media_assets: [{ id: ASSET, account_id: 'acc-1', storage_path: 'acc-1/a.jpg', derived_variants: {}, hidden_at: null }],
    media_library: [{ id: ASSET, account_id: 'acc-1' }],
    content_variants: [],
    content_media_attachments: [],
    content_items: [],
    campaigns: [],
    meta_campaigns: [],
    ad_sets: [],
    ads: [],
    link_in_bio_profiles: [],
    link_in_bio_tiles: [],
    tournaments: [],
    ...extra,
  });
  const removed: string[] = [];
  state.client = {
    ...db.client,
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          removed.push(...paths);
          return { error: null };
        },
      }),
    },
  };
  return { db, removed };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('bulkDeleteMediaAssets', () => {
  it('reports a failed delete in plain words', async () => {
    const { db } = seed();
    db.fail({ table: 'media_assets', operation: 'select' });

    const summary = await bulkDeleteMediaAssets({ assetIds: [ASSET] });

    expect(summary.errors).toEqual([{ assetId: ASSET, message: 'This image could not be deleted. Please try again.' }]);
  });
});

describe('deleteMediaAsset', () => {
  it.each<[string, string, Record<string, Row[]>]>([
    ['a failed post', 'content', { content_variants: [{ media_ids: [ASSET], content_items: post('failed') }] }],
    ['a draft post attachment', 'content', { content_media_attachments: [{ media_id: ASSET, content_items: post('draft') }] }],
    [
      'an unfinished wizard draft',
      'draft',
      { content_items: [{ account_id: 'acc-1', status: 'draft', platform: null, body_draft: { selectedMediaIds: [ASSET] } }] },
    ],
    [
      'an ad set',
      'ad',
      {
        meta_campaigns: [{ id: 'mc', account_id: 'acc-1' }],
        ad_sets: [{ id: 'as', campaign_id: 'mc', adset_media_asset_id: ASSET }],
      },
    ],
    [
      'an ad',
      'ad',
      {
        meta_campaigns: [{ id: 'mc', account_id: 'acc-1' }],
        ad_sets: [{ id: 'as', campaign_id: 'mc', adset_media_asset_id: null }],
        ads: [{ id: 'ad', adset_id: 'as', media_asset_id: ASSET }],
      },
    ],
    ['a link page tile', 'link_in_bio', { link_in_bio_tiles: [{ account_id: 'acc-1', media_asset_id: ASSET }] }],
    ['a link page header', 'link_in_bio', { link_in_bio_profiles: [{ account_id: 'acc-1', hero_media_id: ASSET }] }],
    ['a tournament', 'tournament', { tournaments: [{ account_id: 'acc-1', base_image_story_id: ASSET }] }],
  ])('refuses a picture used by %s', async (_name, reason, tables) => {
    const { db, removed } = seed(tables);

    expect(await deleteMediaAsset({ assetId: ASSET })).toMatchObject({ status: 'in_use', reason });
    expect(db.tables.media_assets).toHaveLength(1);
    expect(removed).toEqual([]);
  });

  it('hides, and keeps the files of, a picture only sent posts use', async () => {
    const { db, removed } = seed({ content_variants: [{ media_ids: [ASSET], content_items: post('posted') }] });

    expect(await deleteMediaAsset({ assetId: ASSET })).toMatchObject({ status: 'hidden' });
    expect(db.tables.media_assets![0]!.hidden_at).toEqual(expect.any(String));
    expect(db.tables.media_library).toHaveLength(1);
    expect(removed).toEqual([]);
  });

  it.each(['content_media_attachments', 'ad_sets', 'link_in_bio_tiles', 'tournaments'])(
    'refuses when %s cannot be checked',
    async (table) => {
      const { db, removed } = seed({ meta_campaigns: [{ id: 'mc', account_id: 'acc-1' }] });
      db.fail({ table, operation: 'select' });

      expect(await deleteMediaAsset({ assetId: ASSET })).toMatchObject({ status: 'check_failed' });
      expect(db.tables.media_assets).toHaveLength(1);
      expect(removed).toEqual([]);
    },
  );

  it('keeps the files when the database refuses the delete', async () => {
    const { db, removed } = seed();
    db.fail({ table: 'media_assets', operation: 'delete' });

    await expect(deleteMediaAsset({ assetId: ASSET })).rejects.toBeTruthy();

    expect(db.tables.media_assets).toHaveLength(1);
    expect(db.tables.media_library).toHaveLength(1);
    expect(removed).toEqual([]);
  });

  it('still removes the files when only the second copy of the row cannot be deleted', async () => {
    const { db, removed } = seed();
    db.fail({ table: 'media_library', operation: 'delete' });

    expect(await deleteMediaAsset({ assetId: ASSET })).toMatchObject({ status: 'deleted' });
    expect(removed).toEqual(['acc-1/a.jpg']);
  });

  it('removes both rows and then the files', async () => {
    const { db, removed } = seed();

    expect(await deleteMediaAsset({ assetId: ASSET })).toMatchObject({ status: 'deleted' });
    expect(db.tables.media_assets).toEqual([]);
    expect(db.tables.media_library).toEqual([]);
    expect(removed).toEqual(['acc-1/a.jpg']);
  });
});

describe('unhideMediaAssets', () => {
  it("shows this brand's hidden picture again, and no one else's", async () => {
    const hidden = { hidden_at: '2026-10-01T00:00:00.000Z' };
    const { db } = seed({
      media_assets: [
        { id: ASSET, account_id: 'acc-1', ...hidden },
        { id: 'theirs', account_id: 'acc-2', ...hidden },
      ],
    });

    expect(await unhideMediaAssets({ assetIds: [ASSET, 'theirs'] })).toEqual({ shownIds: [ASSET] });
    expect(db.tables.media_assets!.map((row) => row.hidden_at)).toEqual([null, hidden.hidden_at]);
  });
});
