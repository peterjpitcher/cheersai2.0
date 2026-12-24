import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

/** Clearing up a failed tournament generation must not strip a post the sender has. */

vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));

import { cleanupFailedGeneration } from '@/lib/tournament/generate';

function world(jobStatus: string) {
  const db = filteringDb({
    publish_jobs: [{ id: 'job-1', content_item_id: 'content-1', account_id: 'acc-1', status: jobStatus, error_code: null }],
    content_items: [{ id: 'content-1' }],
    media_assets: [{ id: 'media-1', account_id: 'acc-1' }],
  });
  const remove = vi.fn().mockResolvedValue({ error: null });
  return { db, remove, client: { ...db.client, storage: { from: () => ({ remove }) } } };
}

const cleanUp = (client: unknown) =>
  cleanupFailedGeneration(client as never, 'acc-1', ['art.png'], ['media-1'], ['content-1']);

describe('cleanupFailedGeneration', () => {
  it('keeps a claimed post, its picture and its file', async () => {
    const { db, remove, client } = world('in_progress');

    await cleanUp(client);

    expect(db.tables.content_items).toHaveLength(1);
    expect(db.tables.media_assets).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes everything when nothing was taken', async () => {
    const { db, remove, client } = world('queued');

    await cleanUp(client);

    expect(db.tables.content_items).toHaveLength(0);
    expect(db.tables.media_assets).toHaveLength(0);
    expect(remove).toHaveBeenCalledWith(['art.png']);
  });

  it('keeps the pictures when it cannot tell what was taken', async () => {
    const { db, remove, client } = world('queued');
    db.fail({ table: 'publish_jobs', operation: 'select' });

    await cleanUp(client);

    expect(db.tables.media_assets).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();
  });
});
