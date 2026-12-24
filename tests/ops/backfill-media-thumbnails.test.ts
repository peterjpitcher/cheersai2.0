import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import { backfillThumbnails, readArguments } from '../../scripts/ops/backfill-media-thumbnails';
import { filteringDb, type Row } from '../helpers/filtering-db';

async function world(rows: Row[]) {
  const picture = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#a57626' } })
    .jpeg()
    .toBuffer();
  const db = filteringDb({ media_assets: rows });
  const uploaded: Array<{ path: string; body: Buffer }> = [];
  const download = vi.fn(async () => ({ data: new Blob([new Uint8Array(picture)]), error: null }));
  const removed: string[] = [];
  const client = {
    from: db.client.from,
    storage: {
      from: () => ({
        download,
        upload: async (path: string, body: Buffer) => {
          uploaded.push({ path, body });
          return { error: null };
        },
        remove: async (paths: string[]) => {
          removed.push(...paths);
          return { error: null };
        },
      }),
    },
  };
  return { db, client: client as never, uploaded, download, removed };
}

const row = (id: string, over: Row = {}): Row => ({
  id,
  account_id: 'brand-1',
  media_type: 'image',
  processed_status: 'ready',
  storage_path: `brand-1/${id}/a.jpg`,
  derived_variants: { original: `brand-1/${id}/a.jpg` },
  ...over,
});
const rows = () => [
  row('old'),
  row('done', { derived_variants: { thumb: 'derived/done/thumb.jpg' } }),
  row('clip', { media_type: 'video' }),
  row('unfinished', { processed_status: 'failed' }),
];

describe('making small pictures for existing uploads', () => {
  it('only reports what it would do unless told to apply', async () => {
    const { client, uploaded, download, db } = await world(rows());

    const report = await backfillThumbnails(client, { apply: false });

    expect(report).toEqual({ needed: 1, made: 0, skipped: 0, failed: [] });
    expect(download).not.toHaveBeenCalled();
    expect(uploaded).toEqual([]);
    expect(db.tables.media_assets![0]!.derived_variants).not.toHaveProperty('thumb');
  });

  it('makes a small picture in the same shape and records it beside the other sizes', async () => {
    const { client, uploaded, db } = await world(rows());

    const report = await backfillThumbnails(client, { apply: true });

    expect(report).toEqual({ needed: 1, made: 1, skipped: 0, failed: [] });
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

  it('writes nothing over a row that changed while the picture was being made', async () => {
    const { client, download, db, removed } = await world([row('old')]);
    const picture = await download();
    download.mockImplementationOnce(async () => {
      db.tables.media_assets![0]!.derived_variants = { original: 'brand-1/old/b.jpg' };
      return picture;
    });
    const from = (client as { from: (table: string) => Record<string, unknown> }).from;
    // The change lands after the last read, just before the write.
    let reads = 0;
    (client as { from: unknown }).from = (table: string) => {
      const builder = from(table) as Record<string, (...args: unknown[]) => unknown>;
      const update = builder.update!;
      builder.update = (value: unknown) => {
        reads += 1;
        db.tables.media_assets![0]!.derived_variants = { original: 'brand-1/old/c.jpg' };
        return update(value);
      };
      return builder;
    };

    const report = await backfillThumbnails(client, { apply: true });

    expect(reads).toBe(1);
    expect(report).toEqual({ needed: 1, made: 0, skipped: 1, failed: [] });
    expect(db.tables.media_assets![0]!.derived_variants).toEqual({ original: 'brand-1/old/c.jpg' });
    expect(removed).toEqual(['derived/old/thumb.jpg']);
  });

  it('leaves alone a picture that was given one in the meantime', async () => {
    const { client, db, uploaded, removed } = await world([row('old'), row('two')]);
    const download = (client as { storage: { from: () => { download: () => Promise<unknown> } } }).storage.from().download;
    vi.mocked(download).mockImplementationOnce(async () => {
      db.tables.media_assets![1]!.derived_variants = { thumb: 'derived/two/thumb.jpg' };
      return (download as () => Promise<unknown>)();
    });

    const report = await backfillThumbnails(client, { apply: true });

    expect(report).toEqual({ needed: 2, made: 1, skipped: 1, failed: [] });
    expect(uploaded.map((entry) => entry.path)).toEqual(['derived/old/thumb.jpg']);
    expect(removed).toEqual([]);
  });

  it('refuses arguments it does not know, rather than running every brand', () => {
    expect(readArguments(['--apply', '--account', 'brand-1'])).toEqual({ apply: true, accountId: 'brand-1' });
    expect(readArguments([])).toEqual({ apply: false, accountId: undefined });
    for (const bad of [['--account=brand-1'], ['--aply'], ['--account'], ['--account', '--apply'], ['brand-1']]) {
      expect(() => readArguments(bad)).toThrow();
    }
  });
});
