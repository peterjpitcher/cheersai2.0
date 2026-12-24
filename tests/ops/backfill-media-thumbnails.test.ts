import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import { backfillThumbnails } from '../../scripts/ops/backfill-media-thumbnails';
import { filteringDb, type Row } from '../helpers/filtering-db';

async function world(rows: Row[]) {
  const picture = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#a57626' } })
    .jpeg()
    .toBuffer();
  const db = filteringDb({ media_assets: rows });
  const uploaded: Array<{ path: string; body: Buffer }> = [];
  const download = vi.fn(async () => ({ data: new Blob([new Uint8Array(picture)]), error: null }));
  const client = {
    from: db.client.from,
    storage: {
      from: () => ({
        download,
        upload: async (path: string, body: Buffer) => {
          uploaded.push({ path, body });
          return { error: null };
        },
      }),
    },
  };
  return { db, client: client as never, uploaded, download };
}

const row = (id: string, over: Row = {}): Row => ({
  id,
  account_id: 'brand-1',
  media_type: 'image',
  storage_path: `brand-1/${id}/a.jpg`,
  derived_variants: { original: `brand-1/${id}/a.jpg` },
  ...over,
});
const rows = () => [
  row('old'),
  row('done', { derived_variants: { thumb: 'derived/done/thumb.jpg' } }),
  row('clip', { media_type: 'video' }),
];

describe('making small pictures for existing uploads', () => {
  it('only reports what it would do unless told to apply', async () => {
    const { client, uploaded, download, db } = await world(rows());

    const report = await backfillThumbnails(client, { apply: false });

    expect(report).toEqual({ needed: 1, made: 0, failed: [] });
    expect(download).not.toHaveBeenCalled();
    expect(uploaded).toEqual([]);
    expect(db.tables.media_assets![0]!.derived_variants).not.toHaveProperty('thumb');
  });

  it('makes a small picture in the same shape and records it beside the other sizes', async () => {
    const { client, uploaded, db } = await world(rows());

    const report = await backfillThumbnails(client, { apply: true });

    expect(report).toEqual({ needed: 1, made: 1, failed: [] });
    expect(uploaded.map((entry) => entry.path)).toEqual(['derived/old/thumb.jpg']);
    expect(await sharp(uploaded[0]!.body).metadata()).toMatchObject({ width: 480, height: 240 });
    expect(db.tables.media_assets![0]!.derived_variants).toEqual({
      original: 'brand-1/old/a.jpg',
      thumb: 'derived/old/thumb.jpg',
    });
  });

  it('carries on past a picture it cannot read, and says which', async () => {
    const { client, download } = await world([row('broken'), row('old')]);
    download.mockResolvedValueOnce({ data: null as never, error: new Error('gone') as never });

    const report = await backfillThumbnails(client, { apply: true });

    expect(report.made).toBe(1);
    expect(report.failed).toEqual(['broken']);
  });
});
