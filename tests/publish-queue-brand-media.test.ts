import { describe, expect, it } from 'vitest';

import { PublishQueueWorker, createDefaultConfig } from '../supabase/functions/publish-queue/worker';
import { createTwoBrandDb } from './helpers/two-brand-db';

/** Media belongs to the brand: the publish worker reads only the post's brand's media. */

interface MediaReads {
  loadMedia(accountId: string, mediaIds: string[], placement: 'feed'): Promise<Array<{ id: string }>>;
  resolveSourceMediaPath(accountId: string, mediaIds: string[], placement: 'feed'): Promise<string | null>;
}

const asset = (id: string, brand: string) => ({
  id,
  account_id: brand,
  storage_path: `${brand}/${id}/photo.jpg`,
  media_type: 'image',
  mime_type: 'image/jpeg',
  derived_variants: {},
});

function worker() {
  const db = createTwoBrandDb({ media_assets: [asset('own', 'brand-a'), asset('other', 'brand-b')] });
  return {
    db,
    reads: new PublishQueueWorker(createDefaultConfig(), db.client as never) as unknown as MediaReads,
  };
}

describe('publish worker media reads', () => {
  it("loads only the post's brand's media", async () => {
    const { db, reads } = worker();

    const media = await reads.loadMedia('brand-a', ['own', 'other'], 'feed');

    expect(media.map((item) => item.id)).toEqual(['own']);
    expect(db.signed).toEqual(['brand-a/own/photo.jpg']);
  });

  it("finds no banner source in another brand's media", async () => {
    const { reads } = worker();

    expect(await reads.resolveSourceMediaPath('brand-a', ['own'], 'feed')).toBe('brand-a/own/photo.jpg');
    expect(await reads.resolveSourceMediaPath('brand-a', ['other'], 'feed')).toBeNull();
  });
});
