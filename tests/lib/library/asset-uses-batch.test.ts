import { describe, expect, it } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

import { findAssetUses } from '@/lib/library/asset-use';

/** Each picture asked about gets its own answer, however many are asked at once. */

const ids = Array.from({ length: 130 }, (_, at) => `asset-${String(at).padStart(3, '0')}`);
const post = (status: string) => ({ account_id: 'acc-1', status });

const seed = () =>
  filteringDb({
    content_variants: [
      { media_ids: ['asset-001'], content_items: post('posted') },
      { media_ids: ['not-asked', 'asset-110'], content_items: post('draft') },
    ],
    link_in_bio_tiles: [{ account_id: 'acc-1', media_asset_id: 'asset-120' }],
  });

describe('findAssetUses', () => {
  it('answers for every picture, across more than one chunk', async () => {
    const uses = await findAssetUses(seed().client as never, 'acc-1', ids);

    expect(uses.size).toBe(130);
    expect(uses.get('asset-001')).toEqual({ state: 'sent_only' });
    expect(uses.get('asset-110')).toEqual({ state: 'in_use', reason: 'content' });
    expect(uses.get('asset-120')).toEqual({ state: 'in_use', reason: 'link_in_bio' });
    expect([...uses.values()].filter((use) => use.state === 'unused')).toHaveLength(127);
  });

  it('fails as a whole when one read fails, so nothing counts as unused', async () => {
    const db = seed();
    db.fail({ table: 'tournaments', operation: 'select' });

    await expect(findAssetUses(db.client as never, 'acc-1', ids)).rejects.toBeTruthy();
  });
});
