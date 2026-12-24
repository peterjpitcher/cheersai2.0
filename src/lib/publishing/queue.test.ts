import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MetaPlatform as Platform } from '@/types/content';

import { filteringDb, type Row } from '../../../tests/helpers/filtering-db';

const service = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => service.client }));

const inserted: Row[] = [];
let insertError: { code?: string; message: string } | null = null;
let variantRead: { data: { id: string } | null; error: { message: string } | null };

function insertRecordingClient() {
  return {
    from: (table: string) => {
      if (table === 'content_variants') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => variantRead }) }) };
      }
      return {
        insert: (row: Row) => {
          inserted.push(row);
          return { select: () => ({ single: async () => ({ data: insertError ? null : { id: 'job-1' }, error: insertError }) }) };
        },
      };
    },
  };
}

async function enqueue(overrides: { scheduledAt?: Date; variantId?: string | null; platform?: Platform } = {}) {
  vi.resetModules();
  const { enqueueAndDispatch } = await import('./queue');
  return enqueueAndDispatch({
    contentItemId: 'content-1',
    accountId: 'account-1',
    platform: 'facebook',
    scheduledAt: new Date('2026-06-15T12:00:00.000Z'),
    variantId: 'variant-1',
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  inserted.length = 0;
  insertError = null;
  variantRead = { data: { id: 'variant-from-db' }, error: null };
  service.client = insertRecordingClient();
});

describe('enqueueAndDispatch()', () => {
  it('writes a queued job that the publish-queue function picks up', async () => {
    const result = await enqueue({ variantId: null });

    expect(result.jobId).toBe('job-1');
    expect(inserted).toEqual([{
      account_id: 'account-1',
      content_item_id: 'content-1',
      idempotency_key: 'content-1:facebook:2026-06-15T12:00:00.000Z',
      next_attempt_at: '2026-06-15T12:00:00.000Z',
      status: 'queued',
      placement: 'feed',
      variant_id: 'variant-from-db',
    }]);
  });

  it('refuses a platform the function does not send, before creating a job', async () => {
    await expect(enqueue({ platform: 'gbp' as Platform })).rejects.toThrow('Unsupported publishing platform: gbp');
    expect(inserted).toEqual([]);
  });

  it('creates no job when the post has no variant', async () => {
    variantRead = { data: null, error: null };

    await expect(enqueue({ variantId: null })).rejects.toThrow('has no content variant');
    expect(inserted).toEqual([]);
  });

  it('fails when the variant cannot be read or the job cannot be written', async () => {
    variantRead = { data: null, error: { message: 'fetch failed' } };
    await expect(enqueue({ variantId: null })).rejects.toMatchObject({ message: 'fetch failed' });

    insertError = { code: '', message: 'fetch failed' };
    await expect(enqueue()).rejects.toMatchObject({ message: 'fetch failed' });
  });
});

describe('when the post already has a live job', () => {
  it('returns that job', async () => {
    const db = filteringDb({
      publish_jobs: [{ id: 'live', content_item_id: 'content-1', account_id: 'account-1', placement: 'feed', status: 'in_progress' }],
    });
    service.client = db.client;
    db.fail({ table: 'publish_jobs', operation: 'insert', code: '23505' });
    vi.resetModules();
    const { enqueuePublishJob } = await import('./queue');

    await expect(enqueuePublishJob({
      contentItemId: 'content-1', accountId: 'account-1', platform: 'facebook', scheduledAt: new Date(), variantId: 'variant-1',
    })).resolves.toBe('live');
  });
});
