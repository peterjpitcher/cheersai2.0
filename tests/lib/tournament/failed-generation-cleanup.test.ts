import { describe, expect, it, vi } from 'vitest';


/** Clearing up a failed tournament generation must not strip a post the sender has. */

vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));

import { cleanupFailedGeneration } from '@/lib/tournament/generate';
import { filteringDb } from '../../helpers/filtering-db';

function world(jobStatus: string) {
  const db = filteringDb({
    publish_jobs: [{ id: 'job-1', content_item_id: 'content-1', account_id: 'acc-1', status: jobStatus, error_code: null }],
    content_items: [{ id: 'content-1', account_id: 'acc-1', status: 'scheduled' }],
    media_assets: [{ id: 'media-1', account_id: 'acc-1' }],
  });
  const remove = vi.fn().mockResolvedValue({ error: null });
  return { db, remove, client: { ...db.client, storage: { from: () => ({ remove }) } } };
}

const cleanUp = (client: unknown) =>
  cleanupFailedGeneration(client as never, 'acc-1', [{ path: 'art.png', mediaId: 'media-1', contentId: 'content-1' }]);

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

describe('a run that cannot take its posts back', () => {
  const made = [{ path: 'art.png', mediaId: 'media-1', contentId: 'content-1' }];
  const row = (change: Record<string, unknown> = {}) => ({ id: 'content-1', account_id: 'acc-1', status: 'scheduled', ...change });
  const setup = (post: Record<string, unknown>) => {
    const db = filteringDb({ content_items: [post], publish_jobs: [], media_assets: [{ id: 'media-1', account_id: 'acc-1' }] });
    const remove = vi.fn(async () => ({ error: null }));
    return { db, remove, client: { ...db.client, storage: { from: () => ({ remove }) } } };
  };

  it('leaves them as drafts, with their pictures, and counts them', async () => {
    const { db, remove, client } = setup(row());
    db.fail({ table: 'content_items', operation: 'delete' });

    await expect(cleanupFailedGeneration(client as never, 'acc-1', made)).resolves.toEqual({ drafts: 1, sending: 0, unsure: 0 });

    expect(db.tables.content_items![0]!.status).toBe('draft');
    expect(db.tables.media_assets).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('counts a post the sender has as started', async () => {
    const { db, client } = setup(row({ status: 'publishing' }));
    db.tables.publish_jobs!.push({ id: 'job-1', content_item_id: 'content-1', account_id: 'acc-1', status: 'in_progress', error_code: null });

    await expect(cleanupFailedGeneration(client as never, 'acc-1', made)).resolves.toEqual({ drafts: 0, sending: 1, unsure: 0 });

    expect(db.tables.content_items![0]!.status).toBe('publishing');
  });

  it("never touches another brand's post", async () => {
    const { db, client } = setup(row({ account_id: 'acc-2' }));

    await cleanupFailedGeneration(client as never, 'acc-1', made);

    expect(db.tables.content_items).toEqual([row({ account_id: 'acc-2' })]);
  });
});

