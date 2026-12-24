import { describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** "Replace everywhere" also reaches unfinished drafts and posts in Trash. */

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.client }));

import { replaceMediaAssetEverywhere } from '@/app/(app)/library/actions';

const asset = (id: string): Row => ({
  id,
  account_id: 'acc-1',
  storage_path: `acc-1/${id}.jpg`,
  media_type: 'image',
  processed_status: 'ready',
  tags: [],
  derived_variants: {},
});

describe('replaceMediaAssetEverywhere', () => {
  it('rewrites the pictures a draft holds, and those of a post in Trash', async () => {
    const binned = { id: 'binned', account_id: 'acc-1', status: 'scheduled', deleted_at: '2026-10-01T00:00:00.000Z' };
    const draft = {
      id: 'wizard',
      account_id: 'acc-1',
      status: 'draft',
      platform: null,
      deleted_at: null,
      body_draft: {
        revision: 'r1',
        selectedMediaIds: ['old', 'other'],
        generatedSlotCopies: [{ slotKey: 'a', mediaIds: ['old'] }],
        lastGenerationContext: { mediaIds: ['old'], slots: [] },
      },
    };
    const db = filteringDb({
      media_assets: [asset('old'), asset('new')],
      media_library: [],
      content_items: [binned, draft],
      content_variants: [{ id: 'v', content_item_id: 'binned', media_ids: ['old'], content_items: binned }],
      content_media_attachments: [],
      publish_jobs: [],
      platform_send_jobs: [],
      gbp_posts: [],
      meta_campaigns: [],
    });
    state.client = db.client;

    await replaceMediaAssetEverywhere({ oldAssetId: 'old', newAssetId: 'new' });

    expect(db.tables.content_variants![0]!.media_ids).toEqual(['new']);
    expect(db.tables.content_items![1]!.body_draft).toMatchObject({
      selectedMediaIds: ['new', 'other'],
      generatedSlotCopies: [{ slotKey: 'a', mediaIds: ['new'] }],
      lastGenerationContext: { mediaIds: ['new'], slots: [] },
    });
    // An open tab is told, rather than saving the old picture back.
    expect((db.tables.content_items![1]!.body_draft as { revision: string }).revision).not.toBe('r1');
  });
});
