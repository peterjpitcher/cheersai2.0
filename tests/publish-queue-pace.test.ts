import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Too late, time limits, pace, the missing-jobs net, and a result that will not save. */

vi.mock('https://esm.sh/@supabase/supabase-js@2', () => ({ createClient: vi.fn() }));
vi.mock('https://esm.sh/luxon@3.7.2', async () => await import('luxon'));
const publishToFacebook = vi.hoisted(() => vi.fn());
vi.mock('../supabase/functions/publish-queue/providers/facebook.ts', () => ({ publishToFacebook }));
vi.mock('../supabase/functions/publish-queue/providers/instagram.ts', () => ({ publishToInstagram: vi.fn() }));

import type { ProviderPublishRequest } from '../supabase/functions/publish-queue/providers/types';
import { PublishQueueWorker, createDefaultConfig } from '../supabase/functions/publish-queue/worker';
import { filteringDb, type Row } from './helpers/filtering-db';

const NOW = '2026-10-25T12:00:00.000Z';
const hoursAgo = (hours: number) => new Date(Date.parse(NOW) - hours * 3_600_000).toISOString();

interface Post {
  id: string;
  account?: string;
  job?: Row | null;
  content?: Row;
}

function world(posts: Post[]) {
  const accounts = [...new Set(posts.map((post) => post.account ?? 'acc-1'))];
  return filteringDb({
    publish_jobs: posts.flatMap((post) =>
      post.job === null
        ? []
        : [{
            id: `job-${post.id}`, content_item_id: post.id, variant_id: `variant-${post.id}`,
            account_id: post.account ?? 'acc-1', status: 'queued', attempt: 0, placement: 'feed',
            next_attempt_at: NOW, updated_at: NOW, error_code: null, provider_response: null, ...post.job,
          }]),
    content_items: posts.map((post) => ({
      id: post.id, account_id: post.account ?? 'acc-1', status: 'scheduled', deleted_at: null, platform: 'facebook',
      placement: 'feed', scheduled_for: NOW, prompt_context: null, campaigns: null, updated_at: NOW, ...post.content,
    })),
    content_variants: posts.map((post) => ({
      id: `variant-${post.id}`, content_item_id: post.id, body: post.id, media_ids: [], updated_at: NOW,
    })),
    social_connections: accounts.map((account) => ({
      id: `conn-${account}`, account_id: account, provider: 'facebook', status: 'active', access_token: 'token',
      metadata: { pageId: '1' },
    })),
    posting_defaults: accounts.map((account) => ({ account_id: account, banners_enabled: false })),
  });
}

class Worker extends PublishQueueWorker {
  protected async checkPublishHold(): Promise<null> {
    return null;
  }
}

const workerFor = (db: ReturnType<typeof world>) => new Worker(createDefaultConfig(), db.client as never);
const run = (db: ReturnType<typeof world>) => workerFor(db).processDueJobs('test');
const jobOf = (db: ReturnType<typeof world>, id: string) => db.tables.publish_jobs!.find((row) => row.content_item_id === id)!;
const postOf = (db: ReturnType<typeof world>, id: string) => db.tables.content_items!.find((row) => row.id === id)!;
const posted = { platform: 'facebook', externalId: 'fb-1', payloadPreview: '', publishedAt: NOW };
const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  publishToFacebook.mockReset();
  publishToFacebook.mockImplementation(async (request: ProviderPublishRequest) => {
    await request.beforePublish?.({});
    return posted;
  });
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a feed post long past its time', () => {
  it('is failed as too late and the owner is told', async () => {
    // Re-armed just now, but planned more than a day ago, as a billing release can leave it.
    const db = world([{ id: 'old', content: { scheduled_for: hoursAgo(25) } }]);

    await run(db);

    expect(publishToFacebook).not.toHaveBeenCalled();
    expect(jobOf(db, 'old')).toMatchObject({
      status: 'failed', last_error: 'The post was more than a day late, so it was not sent.',
    });
    expect(postOf(db, 'old').status).toBe('failed');
    expect(db.tables.notifications!.map((row) => row.category)).toEqual(['publish_failed']);
  });

  // 25 October 2026 is the day the clocks go back: the limit is 24 real hours.
  it('still goes out within a day of its time', async () => {
    const db = world([{ id: 'late', content: { scheduled_for: hoursAgo(23.9) } }]);

    await run(db);

    expect(postOf(db, 'late').status).toBe('posted');
  });
});

describe('a time-out before anything was published', () => {
  it('tries a story again within seconds', async () => {
    const db = world([{ id: 's', job: { placement: 'story' }, content: { placement: 'story' } }]);
    publishToFacebook.mockRejectedValue(timeout());

    await run(db);

    expect(jobOf(db, 's')).toMatchObject({ status: 'queued', next_attempt_at: '2026-10-25T12:00:45.000Z' });
  });

  it('tries again when drawing the banner times out', async () => {
    const db = world([{ id: 'b' }]);
    const worker = workerFor(db);
    (worker as unknown as { renderBannerPreflight: () => Promise<never> }).renderBannerPreflight = () =>
      Promise.reject(timeout());

    await worker.processDueJobs('test');

    expect(jobOf(db, 'b').status).toBe('queued');
    expect(publishToFacebook).not.toHaveBeenCalled();
  });

  it('is not what a time-out on the publishing call counts as: that is never sent again', async () => {
    const db = world([{ id: 'p' }]);
    publishToFacebook.mockImplementation(async (request: ProviderPublishRequest) => {
      await request.beforePublish?.({});
      throw timeout();
    });

    await run(db);
    vi.setSystemTime(Date.now() + 3_600_000);
    await run(db);

    expect(publishToFacebook).toHaveBeenCalledOnce();
    expect(jobOf(db, 'p')).toMatchObject({ status: 'uncertain', next_attempt_at: null });
  });

  it('gives up once the attempts are used, and says so', async () => {
    const db = world([{ id: 's', job: { placement: 'story', attempt: 2 }, content: { placement: 'story' } }]);
    publishToFacebook.mockRejectedValue(timeout());

    await run(db);

    expect(jobOf(db, 's').status).toBe('failed');
    expect(db.tables.notifications!.map((row) => row.category)).toEqual(['story_publish_failed']);
  });

  it('sends the operator no email for a failure the owner is told about by the app', async () => {
    const db = world([{ id: 'a' }]);
    publishToFacebook.mockRejectedValue(new Error('No'));
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const config = { ...createDefaultConfig(), resendApiKey: 'k', resendFrom: 'a@b.test', alertEmail: 'c@d.test' };
    config.retries.maxAttempts = 1;

    await new Worker(config, db.client as never).processDueJobs('test');

    expect(jobOf(db, 'a').status).toBe('failed');
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('several posts due at once', () => {
  /** Holds every send open until released, and records the order they start in. */
  function heldSends() {
    const started: string[] = [];
    const release: Array<() => void> = [];
    publishToFacebook.mockImplementation(async (request: ProviderPublishRequest) => {
      started.push(request.payload.body);
      await new Promise<void>((resolve) => release.push(resolve));
      return posted;
    });
    return { started, release };
  }

  const settle = () => vi.advanceTimersByTimeAsync(0);
  const at = (second: number) => ({ next_attempt_at: hoursAgo((10 - second) / 3600) });

  it("sends different brands together and one brand's posts one after another", async () => {
    const db = world([
      { id: 'a1', account: 'a', job: at(1) },
      { id: 'a2', account: 'a', job: at(2) },
      { id: 'b1', account: 'b', job: at(3) },
    ]);
    const { started, release } = heldSends();

    const running = run(db);
    await settle();
    expect(started).toEqual(['a1', 'b1']);

    release[0]!();
    await settle();
    expect(started).toEqual(['a1', 'b1', 'a2']);

    release.forEach((done) => done());
    await settle();
    await running;
  });

  it('runs no more than four brands at once', async () => {
    const db = world(['a', 'b', 'c', 'd', 'e'].map((account) => ({ id: `${account}1`, account })));
    const { started, release } = heldSends();

    const running = run(db);
    await settle();
    expect(started).toHaveLength(4);

    release.forEach((done) => done());
    await settle();
    release.forEach((done) => done());
    await running;
  });

  it('claims nothing it might not finish, and leaves the rest for the next run', async () => {
    const db = world([{ id: 'a1', job: at(1) }, { id: 'a2', job: at(2) }]);
    publishToFacebook.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 41_000);
      return posted;
    });

    const result = await run(db);

    expect(result.processed).toBe(1);
    expect(jobOf(db, 'a2')).toMatchObject({ status: 'queued', attempt: 0 });
  });
});

describe('the safety net for posts with no job', () => {
  it('looks past the first fifty, oldest first', async () => {
    const earlier = Array.from({ length: 120 }, (_, index) => ({
      id: `held-${index}`,
      job: { status: 'held', next_attempt_at: hoursAgo(2) },
      content: { scheduled_for: hoursAgo(2) },
    }));
    const db = world([...earlier, { id: 'missing', job: null, content: { scheduled_for: hoursAgo(1) } }]);

    await run(db);

    expect(jobOf(db, 'missing')).toBeDefined();
    expect(console.info).toHaveBeenCalledWith('[publish-queue] inserted 1 missing publish jobs');
  });
});

describe('a result that will not save, when marking it unconfirmed fails too', () => {
  it('keeps the accepted id and writes it before the run ends', async () => {
    const db = world([{ id: 'x' }]);
    const status = (value: string) => (row: Row) => row.status === value;
    db.fail({ table: 'publish_jobs', operation: 'update', when: status('succeeded'), times: 3 });
    db.fail({ table: 'publish_jobs', operation: 'update', when: status('uncertain') });

    const running = run(db);
    await vi.advanceTimersByTimeAsync(10_000);
    await running;

    expect(jobOf(db, 'x').status).toBe('succeeded');
    expect(postOf(db, 'x').status).toBe('posted');
    expect(publishToFacebook).toHaveBeenCalledOnce();
  });
});

describe('a story that hits a passing error', () => {
  const story = (scheduledFor: string) =>
    world([{ id: 's', job: { placement: 'story' }, content: { placement: 'story', scheduled_for: scheduledFor } }]);
  const serverError = () =>
    Object.assign(new Error('Meta had a problem'), { graph: { status: 500, message: 'unknown', code: 2, subcode: null } });

  it('is tried again within seconds when nothing can have been created', async () => {
    const db = story(NOW);
    publishToFacebook.mockRejectedValue(serverError());

    await run(db);

    expect(jobOf(db, 's')).toMatchObject({ status: 'queued', next_attempt_at: '2026-10-25T12:00:45.000Z' });
  });

  it('is failed at once when the next try would be outside its window', async () => {
    const db = story(new Date(Date.parse(NOW) - 9.5 * 60_000).toISOString());
    publishToFacebook.mockRejectedValue(serverError());

    await run(db);

    // The ordinary final failure records when it happened.
    expect(jobOf(db, 's')).toMatchObject({ status: 'failed', last_error: 'Meta had a problem', completed_at: expect.any(String) });
  });

  it('is never sent again when the publishing call itself gave no clear answer', async () => {
    const db = story(NOW);
    publishToFacebook.mockImplementation(async (request: ProviderPublishRequest) => {
      await request.beforePublish?.({});
      throw serverError();
    });

    await run(db);
    vi.setSystemTime(Date.now() + 60_000);
    await run(db);

    expect(publishToFacebook).toHaveBeenCalledOnce();
    expect(jobOf(db, 's').status).toBe('uncertain');
  });
});
