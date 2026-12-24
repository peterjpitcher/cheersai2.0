import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A post is sent at most once, and is never lost without the owner being told. */

vi.mock('https://esm.sh/@supabase/supabase-js@2', () => ({ createClient: vi.fn() }));
vi.mock('https://esm.sh/luxon@3.7.2', async () => await import('luxon'));
const publishToFacebook = vi.hoisted(() => vi.fn());
vi.mock('../supabase/functions/publish-queue/providers/facebook.ts', () => ({ publishToFacebook }));
vi.mock('../supabase/functions/publish-queue/providers/instagram.ts', () => ({ publishToInstagram: vi.fn() }));

import { MetaGraphApiError } from '../supabase/functions/publish-queue/providers/meta-error';
import type { ProviderPublishRequest } from '../supabase/functions/publish-queue/providers/types';
import { PublishQueueWorker, createDefaultConfig } from '../supabase/functions/publish-queue/worker';
import { filteringDb, type Row } from './helpers/filtering-db';

const NOW = '2026-12-24T18:00:00.000Z';
const LONG_AGO = '2026-12-24T17:00:00.000Z';

function world(job: Row = {}, content: Row = {}, options: { oldStatusRule?: boolean } = {}) {
  return filteringDb(
    {
      publish_jobs: [
        {
          id: 'job-1', content_item_id: 'content-1', variant_id: 'variant-1', account_id: 'acc-1',
          status: 'queued', attempt: 0, placement: 'feed', next_attempt_at: NOW, updated_at: NOW,
          error_code: null, provider_response: null, ...job,
        },
      ],
      content_items: [
        {
          id: 'content-1', account_id: 'acc-1', status: 'scheduled', deleted_at: null, platform: 'facebook',
          placement: 'feed', scheduled_for: NOW, prompt_context: null, campaigns: null, updated_at: NOW, ...content,
        },
      ],
      content_variants: [{ id: 'variant-1', content_item_id: 'content-1', body: 'Sunday roast', media_ids: [] }],
      social_connections: [
        { id: 'conn-1', account_id: 'acc-1', provider: 'facebook', status: 'active', access_token: 'token', metadata: { pageId: '1' } },
      ],
      posting_defaults: [{ account_id: 'acc-1', banners_enabled: false }],
    },
    options,
  );
}

class Worker extends PublishQueueWorker {
  protected async checkPublishHold(): Promise<null> {
    return null;
  }
}

const workerFor = (db: ReturnType<typeof world>) => new Worker(createDefaultConfig(), db.client as never);
const jobOf = (db: ReturnType<typeof world>) => db.tables.publish_jobs![0]!;
const postOf = (db: ReturnType<typeof world>) => db.tables.content_items![0]!;
/** Runs, letting the short pauses between result writes pass. */
async function run(db: ReturnType<typeof world>) {
  const running = workerFor(db).processDueJobs('test');
  await vi.advanceTimersByTimeAsync(5_000);
  return running;
}
const notices = (db: ReturnType<typeof world>) => (db.tables.notifications ?? []).map((row) => row.category);

const posted = { platform: 'facebook', externalId: 'fb-1', payloadPreview: '', publishedAt: NOW };

/** The provider reaches its publishing call and then `outcome` happens. */
function metaAnswers(outcome: () => unknown) {
  publishToFacebook.mockImplementation(async (request: ProviderPublishRequest) => {
    await request.beforePublish?.({});
    return outcome();
  });
}

const throws = (error: Error) => () => {
  throw error;
};
const graph = (status: number, code?: number) =>
  new MetaGraphApiError(status, { error: { message: 'No', code } }, 'facebook_feed_publish');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  publishToFacebook.mockReset();
  metaAnswers(() => posted);
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('claiming a job', () => {
  it('sends once when two runs take the same job', async () => {
    const db = world();
    const job = { ...jobOf(db) } as never;

    await Promise.all([workerFor(db).handleJob(job), workerFor(db).handleJob(job)]);

    expect(publishToFacebook).toHaveBeenCalledTimes(1);
  });

  it('does not send a job that was moved later between the read and the claim', async () => {
    const db = world();
    const earlier = { ...jobOf(db) } as never;
    jobOf(db).next_attempt_at = '2026-12-25T18:00:00.000Z';

    await workerFor(db).handleJob(earlier);

    expect(publishToFacebook).not.toHaveBeenCalled();
    expect(jobOf(db).status).toBe('queued');
  });
});

describe('an answer from Meta that leaves the post in doubt', () => {
  it.each([
    ['the connection drops or times out', throws(new TypeError('fetch failed'))],
    ['Meta answers 500', throws(graph(500))],
    ['Meta answers 400 with its unknown error code', throws(graph(400, 1))],
    ['Meta answers 400 with code -1', throws(graph(400, -1))],
    ['the answer has no post id', throws(new Error('Facebook response missing post identifier'))],
  ])('is not sent again when %s', async (_name, outcome) => {
    const db = world();
    metaAnswers(outcome);

    await run(db);
    vi.setSystemTime(new Date('2026-12-24T19:00:00.000Z'));
    await run(db);

    expect(publishToFacebook).toHaveBeenCalledTimes(1);
    expect(jobOf(db)).toMatchObject({ status: 'uncertain', error_code: 'SEND_UNCONFIRMED', next_attempt_at: null });
    expect(postOf(db).status).toBe('publishing');
    expect(notices(db)).toEqual(['publish_unconfirmed']);
  });

  it.each([
    ['refuses it with a passing error', graph(400, 9004)],
    ['says to slow down', graph(429, 4)],
  ])('is retried as before when Meta %s', async (_name, error) => {
    const db = world();
    metaAnswers(throws(error));

    await run(db);

    expect(jobOf(db).status).toBe('queued');
  });

  it('is retried when the failure came before the publishing call', async () => {
    const db = world();
    publishToFacebook.mockRejectedValue(new TypeError('fetch failed'));

    await run(db);

    expect(jobOf(db).status).toBe('queued');
  });

  it('does not call Meta when it cannot first record that it is about to', async () => {
    const db = world();
    const sent = vi.fn(() => posted);
    metaAnswers(sent);
    db.fail({
      table: 'publish_jobs',
      operation: 'update',
      when: (row) => (row.provider_response as { send?: { stage?: string } } | undefined)?.send?.stage === 'publishing',
    });

    await run(db);

    expect(sent).not.toHaveBeenCalled();
    expect(jobOf(db).status).toBe('queued');
  });

  it('tries a story again inside its window when that record cannot be written', async () => {
    const db = world({ placement: 'story' }, { placement: 'story' });
    db.fail({
      table: 'publish_jobs',
      operation: 'update',
      when: (row) => (row.provider_response as { send?: { stage?: string } } | undefined)?.send?.stage === 'publishing',
    });

    await run(db);

    expect(jobOf(db)).toMatchObject({ status: 'queued', next_attempt_at: '2026-12-24T18:00:45.000Z' });
    expect(postOf(db).status).toBe('scheduled');
    expect(notices(db)).toEqual([]);
  });

  it('is kept out of sending where the database does not yet allow the uncertain status', async () => {
    const db = world({}, {}, { oldStatusRule: true });
    metaAnswers(throws(new TypeError('fetch failed')));

    await run(db);
    vi.setSystemTime(new Date('2026-12-24T19:00:00.000Z'));
    await run(db);

    expect(publishToFacebook).toHaveBeenCalledTimes(1);
    expect(jobOf(db)).toMatchObject({ status: 'failed', error_code: 'SEND_UNCONFIRMED', completed_at: expect.any(String) });
    expect(postOf(db).status).toBe('publishing');
    expect(db.tables.publish_jobs).toHaveLength(1);
  });
});

describe('a post Meta accepted whose result could not be saved', () => {
  const succeededWrite = (row: Row) => row.status === 'succeeded';

  it('saves on a second try', async () => {
    const db = world();
    db.fail({ table: 'publish_jobs', operation: 'update', when: succeededWrite });

    await run(db);

    expect(jobOf(db).status).toBe('succeeded');
    expect(postOf(db).status).toBe('posted');
  });

  it('is held as unconfirmed, then settled on a later run without sending again', async () => {
    const db = world();
    db.fail({ table: 'publish_jobs', operation: 'update', when: succeededWrite, times: 3 });

    await run(db);
    expect(jobOf(db).status).toBe('uncertain');

    await run(db);
    expect(jobOf(db)).toMatchObject({ status: 'succeeded', error_code: null });
    expect(postOf(db).status).toBe('posted');
    expect(publishToFacebook).toHaveBeenCalledTimes(1);
  });

  it('marks a post posted when only the post update was lost', async () => {
    const db = world({ status: 'succeeded' }, { status: 'publishing', updated_at: LONG_AGO });

    await run(db);

    expect(postOf(db).status).toBe('posted');
  });
});

describe('a job a run left behind', () => {
  const stuck = (stage: string | null, extra: Row = {}) =>
    world(
      {
        status: 'in_progress', attempt: 1, updated_at: LONG_AGO,
        provider_response: stage ? { send: { stage } } : null,
        content_items: { account_id: 'acc-1', platform: 'facebook' }, ...extra,
      },
      { status: 'publishing', updated_at: LONG_AGO },
    );

  it('is sent again when it never reached the publishing call', async () => {
    const db = stuck('claimed');

    await run(db);

    expect(publishToFacebook).toHaveBeenCalledTimes(1);
    expect(jobOf(db).status).toBe('succeeded');
  });

  it('gives up, and says so, once the attempts are used', async () => {
    const db = stuck('claimed', { attempt: 3 });

    await run(db);

    expect(publishToFacebook).not.toHaveBeenCalled();
    expect(jobOf(db).status).toBe('failed');
    expect(jobOf(db).completed_at).toBeTruthy();
    expect(postOf(db).status).toBe('failed');
    expect(notices(db)).toEqual(['publish_failed']);
  });

  it.each([['had reached the publishing call', 'publishing'], ['records no stage', null]])(
    'is never re-sent when it %s',
    async (_name, stage) => {
      const db = stuck(stage);

      await run(db);

      expect(publishToFacebook).not.toHaveBeenCalled();
      expect(jobOf(db).status).toBe('uncertain');
      expect(jobOf(db).completed_at).toBeTruthy();
      expect(notices(db)).toEqual(['publish_unconfirmed']);
    },
  );
});

describe('a database read that fails while a post is prepared', () => {
  it.each(['content_items', 'content_variants', 'social_connections', 'posting_defaults'])(
    'queues the job again when %s cannot be read',
    async (table) => {
      const db = world();
      db.fail({ table, operation: 'select', times: 1, when: () => true });
      const worker = workerFor(db);

      await worker.handleJob({ ...jobOf(db) } as never);

      expect(publishToFacebook).not.toHaveBeenCalled();
      expect(jobOf(db)).toMatchObject({ status: 'queued', next_attempt_at: '2026-12-24T18:05:00.000Z' });
      expect(postOf(db).status).toBe('scheduled');
    },
  );

  it('fails the post once the attempts are used', async () => {
    const db = world({ attempt: 2 });
    db.fail({ table: 'content_variants', operation: 'select' });

    await workerFor(db).handleJob({ ...jobOf(db) } as never);

    expect(jobOf(db).status).toBe('failed');
    expect(jobOf(db).completed_at).toBeTruthy();
    expect(postOf(db).status).toBe('failed');
  });
});

describe('a post the owner has asked to send after all', () => {
  it('is sent once from the state that answer leaves', async () => {
    // What answerUnconfirmedSend writes for "No, send it".
    const db = world({ attempt: 0, provider_response: null }, { status: 'queued' });

    await run(db);
    await run(db);

    expect(publishToFacebook).toHaveBeenCalledTimes(1);
    expect(postOf(db).status).toBe('posted');
  });
});

describe('a story whose details cannot be read', () => {
  it('is tried again within seconds', async () => {
    const db = world({ placement: 'story' }, { placement: 'story' });
    db.fail({ table: 'content_items', operation: 'select', when: () => true });

    await workerFor(db).handleJob({ ...jobOf(db) } as never);

    expect(jobOf(db)).toMatchObject({ status: 'queued', next_attempt_at: '2026-12-24T18:00:45.000Z' });
  });
});

describe('a recovery run that has fallen behind', () => {
  it.each(['claimed', 'publishing'])('leaves a newer claim alone (%s)', async (stage) => {
    const db = world(
      { status: 'in_progress', attempt: 2, updated_at: NOW, provider_response: { send: { stage: 'claimed' } } },
      { status: 'publishing' },
    );
    const asItWasRead = { ...jobOf(db), attempt: 1, updated_at: LONG_AGO, provider_response: { send: { stage } } };

    await (workerFor(db) as unknown as { recoverStuckJob(row: unknown): Promise<void> }).recoverStuckJob(asItWasRead);

    expect(jobOf(db)).toMatchObject({ status: 'in_progress', updated_at: NOW });
  });
});

describe('settling what an earlier run or answer left half done', () => {
  const unconfirmed = (job: Row, post: Row) =>
    world({ status: 'uncertain', error_code: 'SEND_UNCONFIRMED', updated_at: LONG_AGO, ...job }, post);

  it.each(['scheduled', 'queued'])('puts a %s post with an unconfirmed job back to publishing', async (status) => {
    const db = unconfirmed({}, { status, updated_at: LONG_AGO });

    await run(db);

    expect(postOf(db).status).toBe('publishing');
    expect(publishToFacebook).not.toHaveBeenCalled();
  });

  it('leaves it while the job is newly unconfirmed', async () => {
    const db = unconfirmed({ updated_at: NOW }, { status: 'queued' });

    await run(db);

    expect(postOf(db).status).toBe('queued');
  });

  it("dismisses the owner's notice once the result is saved", async () => {
    const db = unconfirmed({ provider_response: { send: { externalId: 'fb-1' } } }, { status: 'publishing' });
    db.tables.notifications = [
      { account_id: 'acc-1', category: 'publish_unconfirmed', metadata: { contentId: 'content-1' }, dismissed_at: null },
    ];

    await run(db);

    expect(postOf(db).status).toBe('posted');
    expect(db.tables.notifications[0]).toMatchObject({ read_at: NOW, dismissed_at: NOW });
  });
});

describe('creating a missing job', () => {
  it('passes over a job another run has just made, without failing the run', async () => {
    const db = world();
    db.tables.publish_jobs = [];
    db.fail({ table: 'publish_jobs', operation: 'insert', code: '23505', times: 2 });

    const result = await run(db);

    expect(result.warnings).toBeUndefined();
  });
});
