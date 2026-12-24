import { afterEach, describe, expect, it, vi } from 'vitest';

import { listPlatformSendJobsForContent, retryPlatformSendJob } from '@/lib/platform-send/data';
import { runPlatformSendCron } from '@/lib/platform-send/run';
import { MAX_SEND_ATTEMPTS } from '@/lib/platform-send/send';
import { getPlatformSender } from '@/lib/platform-send/senders';

import { ACCOUNT, CONNECTION, DUE, OTHER_ACCOUNT, START, TOKEN, createWorld } from './world';

// tests/setup.ts turns enforcement off everywhere; these tests use the real switch.
vi.unmock('@/lib/billing/enforcement');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function setup(options: Parameters<ReturnType<typeof createWorld>['addPost']>[0] = {}) {
  const world = createWorld();
  const post = world.addPost(options);
  return { world, post, run: () => runPlatformSendCron(world.deps) };
}

describe('sending', () => {
  it('claims, sends and records a due post', async () => {
    const { world, post, run } = setup();
    world.send.mockImplementationOnce(async () => {
      expect(world.job(post)).toMatchObject({ state: 'sending', attempts: 1 });
      return { status: 'sent', postId: 'urn:li:share:9', postUrl: 'https://linkedin.example/9' };
    });

    const summary = await run();

    expect(summary.send).toMatchObject({ sent: 1, errors: 0 });
    expect(world.job(post)).toMatchObject({
      state: 'sent',
      platform_post_id: 'urn:li:share:9',
      platform_post_url: 'https://linkedin.example/9',
      sent_at: START,
    });
    expect(world.item(post)?.status).toBe('posted');
    expect(world.send).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: ACCOUNT, connectionId: CONNECTION, accessToken: TOKEN, body: 'We built a new website.' }),
    );
    expect(world.audit.mock.calls.map((call) => (call as unknown as [{ operationType: string }])[0].operationType)).toEqual([
      'publish_attempt',
      'publish_success',
    ]);

    await run();
    expect(world.send).toHaveBeenCalledTimes(1);
  });

  it('signs the images of this brand only, picking the LinkedIn size nearest their shape', async () => {
    const world = createWorld();
    const image = '55555555-5555-4555-8555-555555555555';
    const wide = '66666666-6666-4666-8666-666666666666';
    world.db.seed('media_assets', [
      {
        id: image,
        account_id: ACCOUNT,
        storage_path: 'a/original.jpg',
        media_type: 'image',
        aspect_class: 'square',
        derived_variants: { square: 'a/square.jpg', landscape: 'a/landscape.jpg' },
      },
      {
        id: wide,
        account_id: ACCOUNT,
        storage_path: 'a/wide.png',
        media_type: 'image',
        aspect_class: 'landscape',
        derived_variants: { square: 'a/wide-square.jpg', landscape: 'a/wide-landscape.jpg' },
      },
    ]);
    world.addPost({ mediaIds: [image, wide] });

    await runPlatformSendCron(world.deps);

    expect(world.db.signed.map((entry) => entry.path)).toEqual(['a/square.jpg', 'a/wide-landscape.jpg']);
  });

  it('fails a post whose image belongs to another brand', async () => {
    const world = createWorld();
    const image = '55555555-5555-4555-8555-555555555555';
    world.db.seed('media_assets', [{ id: image, account_id: OTHER_ACCOUNT, storage_path: 'b/x.jpg', media_type: 'image' }]);
    const post = world.addPost({ mediaIds: [image] });

    await runPlatformSendCron(world.deps);

    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'failed', error_code: 'media_missing' });
  });

  it('uses one token per connection per run', async () => {
    const { world, run } = setup();
    world.addPost();
    await run();
    expect(world.send).toHaveBeenCalledTimes(2);
    expect(world.getAccessToken).toHaveBeenCalledTimes(1);
  });

  it('records a refusal, fails the post and alerts once, without the token', async () => {
    const { world, post, run } = setup();
    world.send.mockResolvedValue({ status: 'failed', reason: `Bad text ${TOKEN}`, code: 'refused' });

    await run();
    await run();

    expect(world.job(post)).toMatchObject({ state: 'failed', error_code: 'refused', last_error: 'Bad text [removed]' });
    expect(world.item(post)?.status).toBe('failed');
    expect(world.notifications()).toEqual([
      expect.objectContaining({ account_id: ACCOUNT, category: 'platform_post_failed', urgency: 'urgent' }),
    ]);
    expect(world.send).toHaveBeenCalledTimes(1);
  });

  it('backs off on a retry, honouring the platform, then gives up', async () => {
    const { world, post, run } = setup();
    world.send.mockResolvedValue({ status: 'retry', reason: 'busy', retryAfterSeconds: 600 });

    await run();
    expect(world.job(post)).toMatchObject({
      state: 'pending',
      attempts: 1,
      next_attempt_at: new Date(Date.parse(START) + 10 * MINUTE).toISOString(),
    });

    world.advance(MINUTE);
    await run();
    expect(world.send).toHaveBeenCalledTimes(1);

    for (let attempt = 2; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
      world.advance(31 * MINUTE);
      await run();
    }
    expect(world.send).toHaveBeenCalledTimes(MAX_SEND_ATTEMPTS);
    expect(world.job(post)).toMatchObject({ state: 'failed', error_code: 'still_failing' });
    expect(world.item(post)?.status).toBe('failed');
  });

  it('marks the connection and the post when the platform asks to reconnect', async () => {
    const { world, post, run } = setup();
    const second = world.addPost();
    world.send.mockResolvedValue({ status: 'reconnect', reason: 'expired' });

    await run();

    expect(world.send).toHaveBeenCalledTimes(1);
    expect(world.job(post)).toMatchObject({ state: 'failed', error_code: 'reconnect_needed' });
    expect(world.job(second)).toMatchObject({ state: 'pending' });
    expect(world.db.rows('social_connections')[0].status).toBe('needs_action');
    expect(world.notifications()[0]).toMatchObject({ category: 'platform_reconnect_needed' });

    await run();
    expect(world.job(second)).toMatchObject({ state: 'failed', error_code: 'connection_missing' });
    expect(world.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an uncertain answer', async () => ({ status: 'uncertain' as const, reason: 'no answer' })],
    [
      'a sender that throws',
      async () => {
        throw new Error('socket hang up');
      },
    ],
  ])('never re-sends after %s', async (_label, implementation) => {
    const { world, post, run } = setup();
    world.send.mockImplementation(implementation);

    await run();
    world.advance(2 * HOUR);
    await run();

    expect(world.send).toHaveBeenCalledTimes(1);
    expect(world.job(post)).toMatchObject({ state: 'uncertain' });
    expect(world.item(post)?.status).toBe('scheduled');
    expect(world.notifications()).toEqual([expect.objectContaining({ category: 'platform_post_unconfirmed' })]);
  });

  it('treats a claim left behind as uncertain, not as pending', async () => {
    const { world, post, run } = setup();
    world.db.seed('platform_send_jobs', [
      {
        account_id: ACCOUNT,
        content_item_id: post,
        platform: 'linkedin',
        state: 'sending',
        scheduled_for: DUE,
        attempts: 1,
        claimed_at: new Date(Date.parse(START) - 6 * MINUTE).toISOString(),
      },
    ]);

    await run();

    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'uncertain' });
  });

  it('does not send when another run takes the claim first', async () => {
    const { world, post, run } = setup();
    world.db.beforeUpdate = (table) => {
      const job = world.db.tables.platform_send_jobs[0];
      if (table === 'platform_send_jobs' && job?.state === 'pending') job.state = 'sending';
    };

    await run();

    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'sending' });
  });

  it('leaves a job pending, with no error, while its platform has no sender', async () => {
    const { world, post, run } = setup();
    world.registered.clear();
    world.advance(48 * HOUR);

    const summary = await run();

    expect(world.job(post)).toMatchObject({ state: 'pending', attempts: 0 });
    expect(world.item(post)?.status).toBe('scheduled');
    expect(summary.send.errors).toBe(0);
    expect(summary.stepFailures).toBe(0);
  });

  it.each([
    ['its 2:3 pin size', { pin: 'a/pin.jpg', story: 'a/story.jpg', square: 'a/square.jpg' }, 'a/pin.jpg'],
    ['the tallest size an older upload has', { story: 'a/story.jpg', square: 'a/square.jpg' }, 'a/story.jpg'],
    ['the square when that is all there is', { square: 'a/square.jpg', landscape: 'a/landscape.jpg' }, 'a/square.jpg'],
    ['the original when there are no sizes', {}, 'a/original.jpg'],
  ])('sends a pin %s', async (_label, variants, path) => {
    const world = createWorld();
    world.db.tables.accounts[0].pinterest_enabled = true;
    world.db.tables.social_connections[0].provider = 'pinterest';
    const image = '55555555-5555-4555-8555-555555555555';
    world.db.seed('media_assets', [
      { id: image, account_id: ACCOUNT, storage_path: 'a/original.jpg', media_type: 'image', derived_variants: variants },
    ]);
    world.addPost({ platform: 'pinterest', mediaIds: [image] });

    await runPlatformSendCron(world.deps);

    expect(world.db.signed.map((entry) => entry.path)).toEqual([path]);
  });

  it('has no Pinterest sender without the database it needs', () => {
    expect(getPlatformSender('linkedin')?.platform).toBe('linkedin');
    expect(getPlatformSender('pinterest')).toBeUndefined();
  });

  it('fails a post more than a day late', async () => {
    const { world, post, run } = setup({ scheduledFor: '2026-12-22T09:00:00.000Z' });
    await run();
    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'failed', error_code: 'too_late' });
  });

  it('does not send after the brand is switched off', async () => {
    const { world, post, run } = setup({ scheduledFor: '2026-12-23T11:00:00.000Z' });
    await run();
    world.db.tables.accounts[0].linkedin_enabled = false;
    world.advance(2 * HOUR);

    await run();

    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'failed', error_code: 'switched_off' });
  });
});

describe('the post changing before it is sent', () => {
  const LATER = '2026-12-23T12:00:00.000Z';

  it.each([
    ['binned', { deleted_at: START }],
    ['back to draft', { status: 'draft' }],
  ])('removes the job of a post that is %s', async (_label, change) => {
    const { world, post, run } = setup({ scheduledFor: LATER });
    await run();
    Object.assign(world.db.tables.content_items[0], change);
    world.advance(3 * HOUR);

    await run();

    expect(world.job(post)).toBeUndefined();
    expect(world.send).not.toHaveBeenCalled();
  });

  it('follows a post moved later or earlier', async () => {
    const { world, post, run } = setup({ scheduledFor: '2026-12-23T11:00:00.000Z' });
    await run();

    world.db.tables.content_items[0].scheduled_for = LATER;
    world.advance(90 * MINUTE);
    await run();
    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ scheduled_for: LATER });

    world.db.tables.content_items[0].scheduled_for = DUE;
    await run();
    expect(world.send).toHaveBeenCalledTimes(1);
  });
});

describe('the billing hold', () => {
  function held() {
    const made = setup({ scheduledFor: '2026-12-23T09:59:00.000Z' });
    made.world.db.tables.accounts[0].billing_override = 'suspended';
    made.world.db.seed('app_flags', [{ name: 'billing_enforcement', enabled: true }]);
    return made;
  }

  it('holds and does not send, and says so', async () => {
    const { world, post, run } = held();
    await run();
    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'held', hold_reason: 'entitlement' });
    expect(world.item(post)?.status).toBe('scheduled');
    expect(world.notifications()).toEqual([expect.objectContaining({ category: 'platform_post_held' })]);
  });

  it('releases only a post still to come once the brand may publish', async () => {
    const { world, post, run } = held();
    await run();
    world.db.tables.accounts[0].billing_override = 'comped';

    await run();
    expect(world.job(post)).toMatchObject({ state: 'held' });

    world.db.tables.content_items[0].scheduled_for = '2026-12-23T12:00:00.000Z';
    await run();
    expect(world.job(post)).toMatchObject({ state: 'pending', scheduled_for: '2026-12-23T12:00:00.000Z' });
  });

  it('sends when enforcement is off', async () => {
    const { world, run } = held();
    world.db.tables.app_flags[0].enabled = false;
    await run();
    expect(world.send).toHaveBeenCalledTimes(1);
  });

  it('sends when the check fails, and reports it', async () => {
    const { world, post, run } = setup();
    world.db.fail('app_flags', 'select');

    const summary = await run();

    expect(world.send).toHaveBeenCalledTimes(1);
    expect(world.job(post)).toMatchObject({ state: 'sent' });
    expect(summary.send.errors).toBe(1);
  });

  it('leaves an already held post held while the check fails', async () => {
    const { world, post, run } = held();
    await run();
    world.db.tables.content_items[0].scheduled_for = '2026-12-23T12:00:00.000Z';
    world.db.fail('app_flags', 'select');

    await run();

    expect(world.job(post)).toMatchObject({ state: 'held' });
    expect(world.send).not.toHaveBeenCalled();
  });
});

describe('failures around the send', () => {
  it('keeps a sent job sent when the audit log and post update fail', async () => {
    const { world, post, run } = setup();
    world.audit.mockRejectedValue(new Error('audit down'));
    world.db.fail('content_items', 'update');

    const summary = await run();
    await run();

    expect(world.job(post)).toMatchObject({ state: 'sent' });
    expect(world.send).toHaveBeenCalledTimes(1);
    expect(summary.send.errors).toBeGreaterThan(0);
  });

  it('sends nothing when the claim cannot be written', async () => {
    const { world, run } = setup();
    world.db.fail('platform_send_jobs', 'update');
    const summary = await run();
    expect(world.send).not.toHaveBeenCalled();
    expect(summary.send.errors).toBeGreaterThan(0);
  });
});

describe('retry and reading', () => {
  async function failed() {
    const made = setup();
    made.world.send.mockResolvedValueOnce({ status: 'failed', reason: 'no', code: 'refused' });
    await made.run();
    return { ...made, jobId: String(made.world.job(made.post)?.id) };
  }

  it('queues a failed post again at the present time', async () => {
    const { world, post, jobId, run } = await failed();

    await expect(retryPlatformSendJob(ACCOUNT, jobId, { db: world.deps.db, now: world.deps.now() })).resolves.toEqual({
      success: true,
    });
    expect(world.job(post)).toMatchObject({ state: 'pending', attempts: 0, last_error: null, scheduled_for: START });
    expect(world.item(post)?.status).toBe('scheduled');

    await run();
    expect(world.job(post)).toMatchObject({ state: 'sent' });
  });

  it("refuses another brand's job and a job that is not failed or uncertain", async () => {
    const { world, post, jobId, run } = await failed();
    const options = { db: world.deps.db, now: world.deps.now() };

    expect((await retryPlatformSendJob(OTHER_ACCOUNT, jobId, options)).error).toBeTruthy();
    expect(world.job(post)).toMatchObject({ state: 'failed' });

    await retryPlatformSendJob(ACCOUNT, jobId, options);
    await run();
    expect((await retryPlatformSendJob(ACCOUNT, jobId, options)).error).toBeTruthy();
    expect(world.send).toHaveBeenCalledTimes(2);
  });

  it('puts the post back and says so when the job cannot be written', async () => {
    const { world, post, jobId } = await failed();
    world.db.fail('platform_send_jobs', 'update');

    const result = await retryPlatformSendJob(ACCOUNT, jobId, { db: world.deps.db, now: world.deps.now() });

    expect(result.error).toBeTruthy();
    expect(world.item(post)?.status).toBe('failed');
  });

  it("lists only the brand's own jobs", async () => {
    const { world, post } = await failed();

    await expect(listPlatformSendJobsForContent(ACCOUNT, [post], world.deps.db)).resolves.toEqual([
      expect.objectContaining({ contentItemId: post, state: 'failed', errorCode: 'refused' }),
    ]);
    await expect(listPlatformSendJobsForContent(OTHER_ACCOUNT, [post], world.deps.db)).resolves.toEqual([]);
  });
});

describe('GET /api/cron/platform-send', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('@/lib/platform-send/deps');
    vi.doUnmock('@/lib/notifications/publish-queue-watch');
    vi.doUnmock('@/lib/supabase/service');
    vi.resetModules();
  });

  async function get(headers: Record<string, string> = {}) {
    vi.resetModules();
    const { GET } = await import('@/app/api/cron/platform-send/route');
    return GET(new Request('https://cheers.example/api/cron/platform-send', { headers }));
  }

  it('refuses a request without the cron secret', async () => {
    vi.stubEnv('CRON_SECRET', 'cron-secret');
    expect((await get()).status).toBe(401);
    expect((await get({ authorization: 'Bearer wrong' })).status).toBe(401);
  });

  it('runs for an authorised request and answers 500 when a step fails', async () => {
    vi.stubEnv('CRON_SECRET', 'cron-secret');
    const world = createWorld();
    vi.doMock('@/lib/platform-send/deps', () => ({ defaultPlatformSendDeps: async () => world.deps }));
    const watch = vi.fn().mockResolvedValue('healthy');
    vi.doMock('@/lib/notifications/publish-queue-watch', () => ({
      watchPublishQueueHeartbeat: watch,
      watchPublishQueueVersion: vi.fn().mockResolvedValue('healthy'),
    }));
    vi.doMock('@/lib/supabase/service', async (original) => ({
      ...(await original<Record<string, unknown>>()),
      createServiceSupabaseClient: () => ({}),
    }));
    const headers = { authorization: 'Bearer cron-secret' };

    expect((await get(headers)).status).toBe(200);
    expect(watch).toHaveBeenCalledOnce();

    // A watch that fails is reported, and the sends have still run.
    watch.mockRejectedValueOnce(new Error('lookup failed'));
    const failedWatch = await get(headers);
    expect(failedWatch.status).toBe(500);
    expect(await failedWatch.json()).toMatchObject({ publishQueueWatch: 'failed', stepFailures: 0 });

    world.db.fail('accounts', 'select');
    expect((await get(headers)).status).toBe(500);
  });
});

describe('a post deleted as it is claimed', () => {
  it('is not sent, and the claim is given back', async () => {
    const { world, post, run } = setup();
    world.db.beforeUpdate = (table) => {
      // Deleted in the moment the job is claimed.
      if (table !== 'platform_send_jobs') return;
      world.db.tables.content_items.find((row) => row.id === post)!.deleted_at = START;
    };

    await run();

    expect(world.send).not.toHaveBeenCalled();
    expect(world.job(post)).toMatchObject({ state: 'pending', attempts: 0 });
  });
});
