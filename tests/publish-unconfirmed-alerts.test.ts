import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb } from './helpers/filtering-db';

/** Where an unconfirmed send, or a sender left on an old version, shows up. */

const sendEmail = vi.hoisted(() => vi.fn());
const logAdminEvent = vi.hoisted(() => vi.fn());
const service = vi.hoisted(() => ({ client: undefined as unknown }));
const auth = vi.hoisted(() => vi.fn());

vi.mock('@/env', () => ({
  env: { server: { OPERATOR_ALERT_EMAIL: 'ops@test.example' }, client: { NEXT_PUBLIC_SITE_URL: 'https://cheers.test' } },
}));
vi.mock('@/lib/email/resend', () => ({ sendEmail }));
vi.mock('@/lib/admin/audit', () => ({ logAdminEvent }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => service.client,
  createServiceSupabaseClient: () => service.client,
}));
vi.mock('@/lib/notifications/operator-alerts', () => ({ alertRepeatedPublishFailures: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: auth }));

import { GET } from '@/app/api/cron/notify-failures/route';
import { recordPublishQueueVersion, watchPublishQueueVersion } from '@/lib/notifications/publish-queue-watch';
import { listActiveFailedPosts } from '@/lib/planner/notifications';
import { publishFailureText } from '@/lib/publishing/failure-messages';
import { isInFlightStatus } from '@/lib/tournament/published-status';

const NOW = new Date('2026-12-24T18:00:00.000Z');

const unconfirmedJob = (status: string) => ({
  id: 'job-1', content_item_id: 'content-1', account_id: 'acc-1', status, error_code: 'SEND_UNCONFIRMED',
  last_error: null, error_message: 'stored', updated_at: NOW.toISOString(), resolved_at: null,
  content_items: { id: 'content-1', platform: 'facebook', placement: 'feed', scheduled_for: null, status: 'publishing', deleted_at: null },
});

beforeAll(() => {
  process.env.CRON_SECRET = 'test-secret';
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(['uncertain', 'failed'])('an unconfirmed send stored as %s', (status) => {
  it('emails the owner the question once, not a failure notice', async () => {
    const db = filteringDb({
      publish_jobs: [{ ...unconfirmedJob(status), updated_at: new Date().toISOString(), completed_at: new Date().toISOString() }],
      content_items: [{ id: 'content-1', account_id: 'acc-1', platform: 'facebook', placement: 'feed' }],
      accounts: [{ id: 'acc-1', email: 'owner@pub.test', display_name: 'Sam' }],
    });
    service.client = db.client;

    const response = await GET(new Request('http://localhost/api/cron/notify-failures', { headers: { 'x-cron-secret': 'test-secret' } }));

    expect(response.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledOnce();
    const email = sendEmail.mock.calls[0]![0] as { subject: string; html: string };
    expect(email.subject).toBe('Did your Facebook post go out? Please check');
    expect(email.html).toContain('https://cheers.test/planner/content-1');
    expect(`${email.subject}${email.html}`).not.toMatch(/undefined|null|Invalid Date|NaN/);
    expect(db.tables.notifications!.map((row) => row.category)).toEqual(['publish_unconfirmed']);
  });

  it('is in the list of posts needing attention', async () => {
    const job = unconfirmedJob(status);
    const db = filteringDb({ publish_jobs: [job], content_items: [{ ...job.content_items, account_id: 'acc-1' }] });
    service.client = db.client;
    auth.mockResolvedValue({ accountId: 'acc-1', supabase: db.client });

    const list = await listActiveFailedPosts();

    expect(list).toHaveLength(1);
    expect(publishFailureText({ error: list[0]!.lastError, platform: 'facebook' })).toContain('could not confirm');
  });
});

it('shows the owner the too-late reason as it is', () => {
  expect(publishFailureText({ error: 'The post was more than a day late, so it was not sent.', platform: 'facebook' }))
    .toBe('The post was more than a day late, so it was not sent.');
});

it('treats an unconfirmed post as in flight, so it is not queued again', () => {
  expect(isInFlightStatus('uncertain')).toBe(true);
});

describe('the sender being on another version', () => {
  const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);

  it('emails once the mismatch has lasted more than 15 minutes, at most hourly', async () => {
    const db = filteringDb({});
    const client = db.client as never;
    const state = () => db.tables.worker_heartbeats!.at(-1)!;
    // The fake appends on upsert, so keep only the newest row, as the database would.
    const record = async (running: string, at: Date) => {
      await recordPublishQueueVersion(client, running, 'new', at);
      db.tables.worker_heartbeats = [state()];
    };

    await record('old', NOW);
    await record('old', minutes(10));
    await expect(watchPublishQueueVersion(client, minutes(15))).resolves.toBe('healthy');
    await expect(watchPublishQueueVersion(client, minutes(16))).resolves.toBe('alerted');
    expect((sendEmail.mock.calls[0]![0] as { html: string }).html).toContain(
      'Since Thursday 24 December 2026 at 18:00 GMT the publish-queue function has not matched the app. It reports old and the app expects new.',
    );
    expect(logAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'operator_publish_queue_version_alert' }));

    db.tables.admin_audit = [{ action: 'operator_publish_queue_version_alert', created_at: minutes(16).toISOString() }];
    await expect(watchPublishQueueVersion(client, minutes(30))).resolves.toBe('already_alerted');

    // The same mismatch is told once, however long it lasts.
    await expect(watchPublishQueueVersion(client, minutes(600))).resolves.toBe('already_alerted');
    expect(sendEmail).toHaveBeenCalledOnce();

    await record('new', minutes(31));
    await expect(watchPublishQueueVersion(client, minutes(90))).resolves.toBe('healthy');
  });
});
