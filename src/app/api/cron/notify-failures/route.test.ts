/**
 * The cron that tells owners about failed posts, run against an in-memory
 * database: all five platforms, once each, however often it runs.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../../../../tests/helpers/filtering-db';
import { InMemoryNotificationsTable } from '../../../../../tests/helpers/in-memory-notifications';

const sendEmail = vi.hoisted(() => vi.fn());
const service = vi.hoisted(() => ({ client: undefined as unknown }));
const server = vi.hoisted(() => ({ OPERATOR_ALERT_EMAIL: 'ops@test.example' as string | undefined }));
const operatorAlert = vi.hoisted(() => vi.fn());

vi.mock('@/env', () => ({ env: { server, client: { NEXT_PUBLIC_SITE_URL: 'https://app.test' } } }));
vi.mock('@/lib/email/resend', () => ({ sendEmail }));
vi.mock('@/lib/supabase/service', () => ({ tryCreateServiceSupabaseClient: () => service.client }));
vi.mock('@/lib/notifications/operator-alerts', () => ({ alertRepeatedPublishFailures: operatorAlert }));

import { GET } from './route';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

beforeAll(() => {
  process.env.CRON_SECRET = 'test-secret';
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  sendEmail.mockResolvedValue(undefined);
  operatorAlert.mockResolvedValue({ alerted: [], skipped: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const post = (id: string, platform: string, extra: Row = {}): Row => ({
  id, account_id: 'acc-1', platform, placement: 'feed', deleted_at: null, status: 'failed', ...extra,
});

function world(tables: Record<string, Row[]>) {
  const db = filteringDb({
    accounts: [{ id: 'acc-1', email: 'owner@pub.test', display_name: 'Sam', archived_at: null, linkedin_enabled: true }],
    posting_defaults: [],
    notifications: [],
    ...tables,
  });
  service.client = db.client;
  return db;
}

async function run() {
  const response = await GET(new Request('http://localhost/api/cron/notify-failures', { headers: { 'x-cron-secret': 'test-secret' } }));
  return { status: response.status, body: await response.json() };
}

type Email = { to: string; subject: string; html: string };
const emails = () => sendEmail.mock.calls.map((call) => call[0] as Email);
const ownerEmails = () => emails().filter((email) => email.to === 'owner@pub.test');
const BROKEN = /undefined|\bnull\b|NaN|Invalid Date/;

const metaJob = (extra: Row = {}): Row => ({
  id: 'job-1', content_item_id: 'c-1', account_id: 'acc-1', status: 'failed', resolved_at: null, error_message: null,
  last_error: 'Error validating access token (code 190)', error_code: null, updated_at: ago(2), ...extra,
});
const sendJob = (extra: Row = {}): Row => ({
  id: 'job-1', content_item_id: 'c-1', state: 'failed', error_code: 'refused', last_error: 'The platform refused this post.',
  updated_at: ago(2), ...extra,
});
const googleRow = (extra: Row = {}): Row => ({
  id: 'job-1', content_item_id: 'c-1', state: 'failed', google_state: null, hold_reason: 'google_refused',
  last_error: 'Google refused this post.', claimed_at: ago(3), sent_at: null, updated_at: ago(2), ...extra,
});

const PATHS: Array<[string, string, Record<string, Row[]>]> = [
  ['Facebook', 'publish_failed', { content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()] }],
  ['Instagram', 'story_publish_failed', { content_items: [post('c-1', 'instagram', { placement: 'story' })], publish_jobs: [metaJob()] }],
  ['LinkedIn', 'platform_post_failed', { content_items: [post('c-1', 'linkedin')], platform_send_jobs: [sendJob()] }],
  ['Pinterest', 'platform_post_failed', { content_items: [post('c-1', 'pinterest')], platform_send_jobs: [sendJob()] }],
  ['Google', 'google_post_failed', { content_items: [post('c-1', 'facebook', { status: 'posted' })], gbp_posts: [googleRow()] }],
];

describe.each(PATHS)('a failed %s post', (name, category, tables) => {
  it('gives one notice and one email, however often the cron runs', async () => {
    const db = world(structuredClone(tables));

    expect((await run()).status).toBe(200);
    await run();

    expect(db.tables.notifications).toHaveLength(1);
    expect(db.tables.notifications![0]).toMatchObject({ category, metadata: expect.objectContaining({ contentId: 'c-1', email: 'sent' }) });
    expect(ownerEmails()).toHaveLength(1);
    const [email] = ownerEmails();
    expect(email!.subject).toBe(`Your ${name} post was not published: action needed`);
    expect(email!.html).toContain('https://app.test/planner/c-1');
    expect(`${email!.subject}${email!.html}`).not.toMatch(BROKEN);
  });

  it('adds no second notice where the sender has raised one, and still emails', async () => {
    const db = world(structuredClone(tables));
    db.tables.notifications!.push({
      id: 'n-1', account_id: 'acc-1', category, resource_id: name === 'Facebook' || name === 'Instagram' ? null : 'job-1',
      metadata: name === 'Facebook' || name === 'Instagram' ? { jobId: 'job-1' } : null, created_at: ago(1), dismissed_at: null,
    });

    await run();

    expect(db.tables.notifications).toHaveLength(1);
    expect(ownerEmails()).toHaveLength(1);
  });
});

describe('what is sent', () => {
  it('tells the owner of an unconfirmed send and of a Google rejection in their own words', async () => {
    world({
      content_items: [post('c-1', 'linkedin'), post('c-2', 'facebook')],
      platform_send_jobs: [sendJob({ state: 'uncertain' })],
      gbp_posts: [googleRow({ id: 'g-1', content_item_id: 'c-2', state: 'sent', google_state: 'REJECTED', sent_at: ago(30) })],
    });

    await run();

    expect(ownerEmails().map((email) => email.subject).sort()).toEqual([
      'Did your LinkedIn post go out? Please check',
      'Your Google post was not published: action needed',
    ]);
    for (const email of ownerEmails()) expect(email.html).not.toMatch(BROKEN);
  });

  it('never quotes the platform, and has no empty line when no reason was stored', async () => {
    world({
      content_items: [post('c-1', 'facebook'), post('c-2', 'facebook')],
      publish_jobs: [metaJob(), metaJob({ id: 'job-2', content_item_id: 'c-2', last_error: null })],
    });

    await run();

    expect(ownerEmails()).toHaveLength(2);
    for (const email of ownerEmails()) {
      expect(email.html).not.toContain('access token (code');
      expect(email.html).not.toContain('<p></p>');
    }
  });

  it('copies the operator only for a failure the owner cannot put right', async () => {
    world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()] });
    await run();
    expect(emails().map((email) => email.to)).toEqual(['owner@pub.test']);

    sendEmail.mockClear();
    world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob({ last_error: 'something odd happened' })] });
    await run();
    expect(emails().map((email) => email.to)).toEqual(['ops@test.example', 'owner@pub.test']);
  });

  it('sends nothing for a post waiting for an automatic retry', async () => {
    const db = world({ content_items: [post('c-1', 'facebook', { status: 'scheduled' })], publish_jobs: [metaJob({ status: 'queued' })] });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.tables.notifications).toEqual([]);
  });

  it('respects the failure email setting, keeping the notice', async () => {
    const db = world({
      content_items: [post('c-1', 'linkedin')],
      platform_send_jobs: [sendJob()],
      posting_defaults: [{ account_id: 'acc-1', notifications: { emailFailures: false } }],
    });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.tables.notifications).toHaveLength(1);
  });

  it('counts an email sent the old way, and emails again for a later failure of the same job', async () => {
    const db = world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()] });
    db.tables.notifications!.push({
      id: 'n-old', account_id: 'acc-1', category: 'publish_failed_email_sent', metadata: { job_id: 'job-1' }, created_at: ago(1),
    });
    await run();
    expect(sendEmail).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(NOW.getTime() + 30 * 60_000));
    db.tables.publish_jobs![0]!.updated_at = new Date().toISOString();
    await run();
    expect(ownerEmails()).toHaveLength(1);
  });
});

describe('when something goes wrong', () => {
  it('fails the run and tries again when the email cannot be sent', async () => {
    const db = world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()] });
    sendEmail.mockRejectedValueOnce(new Error('rate limited'));

    expect((await run()).status).toBe(500);
    expect((await run()).status).toBe(200);

    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(db.tables.notifications).toHaveLength(1);
  });

  it('fails the run when a notice cannot be stored, and the next run stores and sends it', async () => {
    const db = world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()] });
    db.fail({ table: 'notifications', operation: 'insert' });

    expect((await run()).status).toBe(500);
    expect(sendEmail).not.toHaveBeenCalled();
    await run();

    expect(ownerEmails()).toHaveLength(1);
  });

  it('fails the run when a job table cannot be read', async () => {
    const db = world({});
    db.fail({ table: 'platform_send_jobs', operation: 'select' });

    const { status, body } = await run();

    expect(status).toBe(500);
    expect(body.error).toContain('Send jobs could not be read');
  });

  it('sends one email when two runs overlap', async () => {
    world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()], notifications: [
      { id: 'n-1', account_id: 'acc-1', category: 'publish_failed', metadata: { jobId: 'job-1' }, created_at: ago(1), dismissed_at: null },
    ] });

    await Promise.all([run(), run()]);

    expect(ownerEmails()).toHaveLength(1);
  });

  it('refuses a caller without the secret', async () => {
    const response = await GET(new Request('http://localhost/api/cron/notify-failures'));
    expect(response.status).toBe(401);
  });
});

describe('the badge', () => {
  const open = (id: string, extra: Row = {}): Row => ({
    id, account_id: 'acc-1', category: 'publish_failed', resource_id: null,
    metadata: { jobId: `job-${id}`, contentId: `c-${id}`, email: 'sent' }, created_at: ago(60), read_at: null,
    dismissed_at: null, ...extra,
  });
  const job = (id: string, status: string, extra: Row = {}): Row => ({
    id: `job-${id}`, content_item_id: `c-${id}`, account_id: 'acc-1', status, resolved_at: null, updated_at: ago(3000), ...extra,
  });

  it('keeps one for each problem still open, and drops the rest', async () => {
    const db = world({
      content_items: [
        ...['open', 'sent', 'retried', 'archived'].map((id) => post(`c-${id}`, 'facebook')),
        post('c-deleted', 'facebook', { deleted_at: ago(1) }),
      ],
      publish_jobs: [
        job('open', 'failed'), job('sent', 'succeeded'), job('retried', 'queued'),
        job('archived', 'failed', { resolved_at: ago(1) }), job('deleted', 'failed'),
      ],
      booking_conversion_events: [],
      notifications: [
        ...['open', 'sent', 'retried', 'archived', 'deleted'].map((id) => open(id)),
        open('bookings', { category: 'capi_send_failed', metadata: null }),
        open('old-hold', { category: 'publish_held', metadata: null, created_at: '2026-12-20T10:00:00.000Z' }),
      ],
    });

    await run();

    const unread = db.tables.notifications!.filter((row) => !row.read_at).map((row) => row.id);
    expect(unread).toEqual(['open', 'old-hold']);
  });

  it('keeps the bookings notice while a booking is still refused', async () => {
    const db = world({
      booking_conversion_events: [{ booking_id: 'b-1', account_id: 'acc-1', capi_status: 'failed', occurred_at: ago(60) }],
      notifications: [open('bookings', { category: 'capi_send_failed', metadata: null })],
    });

    await run();

    expect(db.tables.notifications![0]!.read_at).toBeNull();
  });

  it('sends nothing once the owner answers "Leave it" to an unconfirmed post', async () => {
    world({
      content_items: [post('c-1', 'facebook')],
      publish_jobs: [metaJob({ resolved_at: ago(1), error_code: 'SEND_UNCONFIRMED_LEFT', updated_at: ago(1) })],
    });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('who is emailed', () => {
  it('copies the operator even when the owner has failure emails off, once', async () => {
    world({
      content_items: [post('c-1', 'facebook')],
      publish_jobs: [metaJob({ last_error: 'something odd happened' })],
      posting_defaults: [{ account_id: 'acc-1', notifications: { emailFailures: false } }],
    });

    await run();
    await run();

    expect(emails().map((email) => email.to)).toEqual(['ops@test.example']);
    expect(`${emails()[0]!.subject}${emails()[0]!.html}`).not.toMatch(BROKEN);
  });

  it('passes the run for a brand with no email address', async () => {
    world({
      content_items: [post('c-1', 'linkedin')],
      platform_send_jobs: [sendJob()],
      accounts: [{ id: 'acc-1', email: null, display_name: null }],
    });

    expect((await run()).status).toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('a notice this raises', () => {
  it.each(PATHS)('fits the live table for %s', async (_name, _category, tables) => {
    const db = world(structuredClone(tables));
    const ids = { account_id: '6f1b1c1e-8c2a-4c47-9a53-1f2e3d4c5b6a', resource_id: '3c2b1a09-8f7e-4d6c-9b5a-4f3e2d1c0b9a' };

    await run();

    const stored = db.tables.notifications![0]!;
    const table = new InMemoryNotificationsTable();
    expect(() => table.seed({ ...stored, id: undefined, ...ids })).not.toThrow();
  });
});

describe('notices for problems that have gone', () => {
  it('clears a failure once the post has gone out, and leaves older notices alone', async () => {
    const db = world({
      publish_jobs: [metaJob({ status: 'succeeded' })],
      notifications: [
        { id: 'n-1', account_id: 'acc-1', category: 'publish_failed', metadata: { jobId: 'job-1', email: 'sent' }, created_at: ago(60), read_at: null, dismissed_at: null },
        { id: 'n-2', account_id: 'acc-1', category: 'publish_failed', metadata: { jobId: 'job-1' }, created_at: ago(90), read_at: null, dismissed_at: null },
      ],
    });

    await run();

    expect(db.tables.notifications![0]!.read_at).toBe(NOW.toISOString());
    expect(db.tables.notifications![1]!.read_at).toBeNull();
  });
});

describe('a connection that needs reconnecting', () => {
  const notice = (extra: Row = {}): Row => ({
    id: 'n-1', account_id: 'acc-1', category: 'connection_needs_action', resource_id: null,
    metadata: { connectionId: 'conn-1' }, created_at: ago(2), read_at: null, dismissed_at: null, ...extra,
  });
  const connection = (status = 'needs_action'): Row => ({ id: 'conn-1', account_id: 'acc-1', provider: 'instagram', status });

  it('is emailed once, and the notice cleared once reconnected', async () => {
    const db = world({ social_connections: [connection()], notifications: [notice()] });

    await run();
    await run();

    expect(db.tables.notifications).toHaveLength(1);
    expect(ownerEmails()).toHaveLength(1);
    expect(ownerEmails()[0]!.subject).toBe('Reconnect your Instagram account: posts cannot go out');
    expect(ownerEmails()[0]!.html).toContain('https://app.test/connections');
    expect(ownerEmails()[0]!.html).not.toMatch(BROKEN);

    db.tables.social_connections![0]!.status = 'active';
    await run();
    expect(db.tables.notifications![0]!.dismissed_at).toBeTruthy();
  });

  it('says nothing about a half set up connection, which has no notice', async () => {
    world({ social_connections: [connection()] });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
  });
});
