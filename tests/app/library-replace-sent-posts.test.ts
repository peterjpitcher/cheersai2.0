import { describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** "Replace everywhere" changes posts still to go out, and leaves sent ones alone. */

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));

import { replaceMediaAssetEverywhere } from '@/app/(app)/library/actions';
import { unwrapRefusal } from '@/lib/errors/owner-message';

const asset = (id: string): Row => ({
  id,
  account_id: 'acc-1',
  storage_path: `acc-1/${id}.jpg`,
  file_name: `${id}.jpg`,
  media_type: 'image',
  mime_type: 'image/jpeg',
  size_bytes: 1,
  tags: [],
  processed_status: 'ready',
  derived_variants: {},
  hidden_at: null,
});

describe('replaceMediaAssetEverywhere', () => {
  it('leaves posted posts, and posts that may be out, with the picture they have', async () => {
    const posts = ['scheduled', 'posted', 'failed'].map((status) => ({
      id: status,
      account_id: 'acc-1',
      status,
      deleted_at: null,
    }));
    const db = filteringDb({
      media_assets: [asset('old'), asset('new')],
      media_library: [],
      content_items: posts,
      content_variants: posts.map((post) => ({
        id: `v-${post.id}`,
        content_item_id: post.id,
        media_ids: ['old'],
        content_items: post,
      })),
      content_media_attachments: [],
      // The failed one is waiting for the owner to say whether it went out.
      publish_jobs: [{ id: 'j', content_item_id: 'failed', status: 'failed', error_code: 'SEND_UNCONFIRMED' }],
      platform_send_jobs: [],
      gbp_posts: [],
      campaigns: [],
      link_in_bio_profiles: [],
      link_in_bio_tiles: [],
      tournaments: [],
      meta_campaigns: [],
    });
    state.client = db.client;

    const result = unwrapRefusal(await replaceMediaAssetEverywhere({ oldAssetId: 'old', newAssetId: 'new' }));

    expect(db.tables.content_variants!.map((variant) => variant.media_ids)).toEqual([['new'], ['old'], ['old']]);
    expect(result.counts.variants).toBe(1);
  });
});
