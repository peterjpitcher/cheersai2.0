import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';

/** One post has one live job: the sender can make it first, and a rollback must not undo a send. */

const service = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => service.client }));
vi.mock('@/lib/publishing/dispatch', () => ({ dispatchToQStash: vi.fn() }));

import { discardUnsentJobs } from '@/lib/publishing/discard-unsent';

const enqueue = async (options: { contentItemId?: string; placement?: 'feed' | 'story' } = {}) => {
  vi.resetModules();
  const { enqueuePublishJob } = await import('@/lib/publishing/queue');
  return enqueuePublishJob({
    contentItemId: 'content-1', accountId: 'acc-1', platform: 'facebook', scheduledAt: new Date('2026-12-24T18:00:00Z'),
    variantId: 'variant-1', ...options,
  });
};

const job = (id: string, content: string, status: string, extra: Row = {}): Row => ({
  id, content_item_id: content, account_id: 'acc-1', placement: 'feed', status, error_code: null, ...extra,
});

describe('queueing a post the sender has just made a job for', () => {
  let db: ReturnType<typeof filteringDb>;
  beforeEach(() => {
    db = filteringDb({ publish_jobs: [job('old', 'content-1', 'failed'), job('live', 'content-1', 'in_progress')] });
    service.client = db.client;
    db.fail({ table: 'publish_jobs', operation: 'select', code: '42703' });
    db.fail({ table: 'publish_jobs', operation: 'insert', code: '23505' });
  });

  it('returns the live job', async () => {
    await expect(enqueue()).resolves.toBe('live');
  });

  it('still fails when there is no live job for that placement', async () => {
    await expect(enqueue({ placement: 'story' })).rejects.toMatchObject({ code: '23505' });
  });
});

describe('rolling back posts that were never sent', () => {
  it('keeps every post the sender has taken or sent', async () => {
    const db = filteringDb({
      publish_jobs: [
        job('1', 'waiting', 'queued'),
        job('2', 'claimed', 'in_progress'),
        job('3', 'sent', 'succeeded'),
        job('4', 'doubt', 'uncertain'),
        job('5', 'doubt-old-database', 'failed', { error_code: 'SEND_UNCONFIRMED' }),
        job('6', 'refused', 'failed'),
      ],
    });
    const ids = ['waiting', 'claimed', 'sent', 'doubt', 'doubt-old-database', 'refused', 'no-job'];

    const result = await discardUnsentJobs(db.client as never, 'acc-1', ids);

    expect(result.discard).toEqual(['waiting', 'refused', 'no-job']);
    expect(db.tables.publish_jobs!.map((row) => row.id)).toEqual(['2', '3', '4', '5']);
  });

  it('discards no post when the jobs cannot be read', async () => {
    const db = filteringDb({ publish_jobs: [job('2', 'claimed', 'in_progress')] });
    db.fail({ table: 'publish_jobs', operation: 'select' });

    await expect(discardUnsentJobs(db.client as never, 'acc-1', ['claimed'])).rejects.toThrow();
  });
});
