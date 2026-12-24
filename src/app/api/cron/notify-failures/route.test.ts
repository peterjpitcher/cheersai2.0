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

import { retryGoogleVersion } from '@/lib/google-posts/data';
import { clearPostResultsNotices } from '@/lib/notifications/resolve';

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
  last_error: 'Error validating access token (code 190)', error_code: null, completed_at: ago(2), updated_at: ago(2), ...extra,
});
const sendJob = (extra: Row = {}): Row => ({
  id: 'job-1', content_item_id: 'c-1', account_id: 'acc-1', state: 'failed', error_code: 'refused', last_error: 'The platform refused this post.',
  updated_at: ago(2), ...extra,
});
const googleRow = (extra: Row = {}): Row => ({
  id: 'job-1', content_item_id: 'c-1', account_id: 'acc-1', state: 'failed', google_state: null, hold_reason: 'google_refused',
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
  it.each([
    ['an unconfirmed send', { content_items: [post('c-1', 'linkedin')], platform_send_jobs: [sendJob({ state: 'uncertain' })] },
      'Did your LinkedIn post go out? Please check'],
    ['a Google rejection', { content_items: [post('c-1', 'facebook')], gbp_posts: [googleRow({ state: 'sent', google_state: 'REJECTED', sent_at: ago(30) })] },
      'Your Google post was not published: action needed'],
  ])('tells the owner of %s in its own words', async (_case, tables, subject) => {
    world(structuredClone(tables));

    await run();

    expect(ownerEmails().map((email) => email.subject)).toEqual([subject]);
    expect(ownerEmails()[0]!.html).not.toMatch(BROKEN);
  });

  it('never quotes the platform, and has no empty line when no reason was stored', async () => {
    world({
      content_items: [post('c-1', 'facebook'), post('c-2', 'facebook')],
      publish_jobs: [metaJob(), metaJob({ id: 'job-2', content_item_id: 'c-2', last_error: null })],
    });

    await run();

    expect(ownerEmails()).toHaveLength(1);
    for (const email of ownerEmails()) {
      expect(email.html).not.toContain('access token (code');
      expect(email.html).not.toContain('<p></p>');
      expect(email.html).not.toMatch(BROKEN);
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
    db.tables.publish_jobs![0]!.completed_at = new Date().toISOString();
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
        { id: 'n-2', account_id: 'acc-1', category: 'publish_failed', metadata: { jobId: 'job-1' }, created_at: '2026-12-20T10:00:00.000Z', read_at: null, dismissed_at: null },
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

const later = (minutes: number) => vi.setSystemTime(new Date(NOW.getTime() + minutes * 60_000));
const sentNotice = (extra: Row = {}): Row => ({
  id: 'n-1', account_id: 'acc-1', category: 'publish_failed', resource_id: null,
  metadata: { jobId: 'job-1', email: 'sent' }, created_at: ago(60), read_at: null, dismissed_at: null, ...extra,
});
const screeningChange = { error_code: 'SCREENING_REVIEW_REQUIRED', last_error: 'Screening changed. Review and regenerate.' };

describe('a failed job that something else touches', () => {
  it('is not a new failure', async () => {
    world({
      content_items: [post('c-1', 'facebook', { status: 'draft' })],
      publish_jobs: [metaJob({ ...screeningChange, completed_at: ago(61), updated_at: ago(1) })],
      notifications: [sentNotice()],
    });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('is not brought back days later', async () => {
    const db = world({
      content_items: [post('c-1', 'facebook', { status: 'draft' })],
      publish_jobs: [metaJob({ ...screeningChange, completed_at: ago(10 * 24 * 60), updated_at: ago(1) })],
    });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.tables.notifications).toEqual([]);
  });

  it('says nothing for a waiting job a screening change stopped', async () => {
    const db = world({
      content_items: [post('c-1', 'facebook', { status: 'draft' })],
      publish_jobs: [metaJob({ ...screeningChange, completed_at: null, updated_at: ago(1) })],
    });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.tables.notifications).toEqual([]);
  });
});

describe.each(PATHS)('a %s post that fails, is retried and fails again', (name, _category, tables) => {
  it('emails once for each failure', async () => {
    const db = world(structuredClone(tables));
    await run();

    later(30);
    const stamp = new Date().toISOString();
    if (name === 'Google') {
      await retryGoogleVersion(db.client as never, 'acc-1', 'c-1');
      // It fails again before anything claims it, so only the row's own write marks the time.
      Object.assign(db.tables.gbp_posts![0]!, { state: 'failed', hold_reason: 'google_refused', updated_at: stamp });
    } else if (name === 'Facebook' || name === 'Instagram') {
      Object.assign(db.tables.publish_jobs![0]!, { completed_at: stamp, updated_at: stamp });
    } else {
      db.tables.platform_send_jobs![0]!.updated_at = stamp;
    }
    await run();

    expect(ownerEmails()).toHaveLength(2);
  });
});

describe('several failures for one brand in one run', () => {
  const three = () => ({
    content_items: [post('c-1', 'facebook'), post('c-2', 'linkedin'), post('c-3', 'pinterest')],
    publish_jobs: [metaJob()],
    platform_send_jobs: [sendJob({ id: 'job-2', content_item_id: 'c-2' }), sendJob({ id: 'job-3', content_item_id: 'c-3', state: 'uncertain' })],
  });

  it('makes one email that lists them all', async () => {
    const db = world(three());

    expect((await run()).status).toBe(200);
    await run();

    expect(ownerEmails()).toHaveLength(1);
    const [email] = ownerEmails();
    expect(email!.subject).toBe('3 posts need your attention');
    for (const id of ['c-1', 'c-2', 'c-3']) expect(email!.html).toContain(`https://app.test/planner/${id}`);
    expect(email!.html).not.toMatch(BROKEN);
    expect(db.tables.notifications!.map((row) => (row.metadata as Row).email)).toEqual(['sent', 'sent', 'sent']);
  });

  it('carries the reconnect message in the same email when a connection has gone', async () => {
    const db = world({
      content_items: [post('c-1', 'facebook')],
      publish_jobs: [metaJob()],
      social_connections: [{ id: 'conn-1', account_id: 'acc-1', provider: 'facebook', status: 'needs_action' }],
      notifications: [
        { id: 'n-c', account_id: 'acc-1', category: 'connection_needs_action', resource_id: null, metadata: { connectionId: 'conn-1' }, created_at: ago(2), read_at: null, dismissed_at: null },
      ],
    });

    await run();
    await run();

    expect(ownerEmails()).toHaveLength(1);
    expect(ownerEmails()[0]!.html).toContain('https://app.test/connections');
    expect(ownerEmails()[0]!.html).toContain('https://app.test/planner/c-1');
    expect(ownerEmails()[0]!.subject).toBe('Reconnect your Facebook Page: a post was not published');
    expect(ownerEmails()[0]!.html).not.toMatch(BROKEN);
    expect((db.tables.notifications![0]!.metadata as Row).email).toBe('sent');
  });
});

describe('an email that cannot be sent', () => {
  it('is given a key that stays the same, and stops being tried', async () => {
    const db = world({ content_items: [post('c-1', 'facebook')], publish_jobs: [metaJob()] });
    sendEmail.mockRejectedValue(new Error('refused'));

    for (let attempt = 0; attempt < 20; attempt += 1) await run();

    expect(sendEmail).toHaveBeenCalledTimes(12);
    const keys = sendEmail.mock.calls.map((call) => (call[0] as { idempotencyKey?: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBeTruthy();
    expect((db.tables.notifications![0]!.metadata as Row).email).toBe('gave_up');
    expect((await run()).status).toBe(200);
  });
});

describe('a connection with no notice', () => {
  const broken = (extra: Row = {}): Row => ({
    id: 'conn-1', account_id: 'acc-1', provider: 'facebook', status: 'needs_action', access_token: null, metadata: { pageId: '123' }, ...extra,
  });
  const vault = [{ social_connection_id: 'conn-1', token_type: 'access' }];

  it('is noticed and emailed once, however long it stays broken', async () => {
    const db = world({ social_connections: [broken()], token_vault: vault });

    await run();
    later(3 * 24 * 60);
    await run();

    expect(db.tables.notifications).toHaveLength(1);
    expect(ownerEmails()).toHaveLength(1);
    expect(ownerEmails()[0]!.subject).toBe('Reconnect your Facebook Page: posts cannot go out');
  });

  it('is not raised again after the owner has dismissed it', async () => {
    const db = world({ social_connections: [broken()], token_vault: vault });
    await run();
    db.tables.notifications![0]!.dismissed_at = new Date().toISOString();

    later(3 * 24 * 60);
    await run();

    expect(db.tables.notifications).toHaveLength(1);
  });

  it.each([
    ['the owner disconnected', broken(), []],
    ['never finished setting up', broken({ metadata: {} }), vault],
  ])('says nothing about one %s', async (_case, connection, tokens) => {
    const db = world({ social_connections: [connection], token_vault: tokens });

    await run();

    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.tables.notifications).toEqual([]);
  });
});

describe('a solved problem that never had an email stamp', () => {
  it('is cleared when it is recent enough', async () => {
    const db = world({
      publish_jobs: [metaJob({ status: 'succeeded' })],
      notifications: [
        sentNotice({ id: 'n-new', metadata: { jobId: 'job-1' }, created_at: ago(30) }),
        sentNotice({ id: 'n-old', metadata: { jobId: 'job-1' }, created_at: '2026-12-20T10:00:00.000Z' }),
      ],
    });

    await run();

    expect(db.tables.notifications![0]!.read_at).toBe(NOW.toISOString());
    expect(db.tables.notifications![1]!.read_at).toBeNull();
  });

  it('marks a solved connection warning as solved, even one already read', async () => {
    const db = world({
      social_connections: [{ id: 'conn-1', account_id: 'acc-1', provider: 'facebook', status: 'active' }],
      notifications: [
        sentNotice({ category: 'connection_needs_action', metadata: { connectionId: 'conn-1' }, read_at: ago(1) }),
      ],
    });

    await run();

    expect(db.tables.notifications![0]!.metadata).toMatchObject({ solved: true });
  });
});

describe('a Google post the owner has dismissed', () => {
  it('has its notice cleared', async () => {
    const db = world({
      content_items: [post('c-1', 'facebook', { status: 'posted' })],
      gbp_posts: [googleRow({ state: 'skipped', hold_reason: 'skipped_by_person' })],
      notifications: [sentNotice({ category: 'google_post_failed' })],
    });

    await run();

    expect(db.tables.notifications![0]!.read_at).toBeTruthy();
  });
});

describe('a large backlog', () => {
  it('reads every row and every post, however many there are', { timeout: 30_000 }, async () => {
    const ids = Array.from({ length: 1050 }, (_, index) => String(index).padStart(4, '0'));
    const db = world({
      content_items: ids.map((id) => post(`c-${id}`, 'facebook')),
      publish_jobs: ids.map((id) => metaJob({ id: `job-${id}`, content_item_id: `c-${id}` })),
    });

    const { status, body } = await run();

    expect(body).toMatchObject({ errors: 0, processed: 1050, emailed: 1050 });
    expect(status).toBe(200);
    expect(db.tables.notifications).toHaveLength(1050);
    expect(ownerEmails()).toHaveLength(1);
  });
});

describe('a post results warning', () => {
  it('is marked solved and read for that connection only', async () => {
    const warning = (id: string, connectionId: string): Row => ({
      id, account_id: 'acc-1', category: 'post_results_stopped', resource_id: connectionId, metadata: null,
      created_at: ago(60), read_at: null, dismissed_at: null,
    });
    const db = world({ notifications: [warning('n-1', 'conn-1'), warning('n-2', 'conn-2')] });

    await clearPostResultsNotices(db.client as never, 'acc-1', 'conn-1');

    expect(db.tables.notifications![0]).toMatchObject({ read_at: NOW.toISOString(), metadata: { solved: true } });
    expect(db.tables.notifications![1]!.read_at).toBeNull();
  });
});

describe('a run that runs out of time', () => {
  it('fails, so the emails still waiting are seen', async () => {
    const db = world({
      accounts: ['acc-1', 'acc-2', 'acc-3'].map((id) => ({ id, email: `${id}@pub.test`, display_name: null })),
      content_items: ['acc-1', 'acc-2', 'acc-3'].map((id, index) => post(`c-${index}`, 'facebook', { account_id: id })),
      publish_jobs: ['acc-1', 'acc-2', 'acc-3'].map((id, index) => metaJob({ id: `job-${index}`, content_item_id: `c-${index}`, account_id: id })),
    });
    sendEmail.mockImplementation(async () => vi.setSystemTime(new Date(Date.now() + 50_000)));

    const { status, body } = await run();

    expect(status).toBe(500);
    expect(body).toMatchObject({ emailed: 1, errors: 2 });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(db.tables.notifications).toHaveLength(3);
  });
});

describe('an email listing several things', () => {
  it('names each broken connection and says a Google post was rejected', async () => {
    const connection = (id: string, provider: string): Row => ({ id, account_id: 'acc-1', provider, status: 'needs_action' });
    const notice = (id: string, connectionId: string): Row => ({
      id, account_id: 'acc-1', category: 'connection_needs_action', resource_id: null, metadata: { connectionId },
      created_at: ago(2), read_at: null, dismissed_at: null,
    });
    world({
      content_items: [post('c-1', 'facebook', { status: 'posted' })],
      gbp_posts: [googleRow({ state: 'sent', google_state: 'REJECTED', sent_at: ago(30) })],
      social_connections: [connection('conn-1', 'facebook'), connection('conn-2', 'linkedin')],
      notifications: [notice('n-1', 'conn-1'), notice('n-2', 'conn-2')],
    });

    await run();

    expect(ownerEmails()).toHaveLength(1);
    const [email] = ownerEmails();
    expect(email!.subject).toBe('Reconnect your accounts: a post needs your attention');
    expect(email!.html).toContain('<strong>Facebook Page</strong>');
    expect(email!.html).toContain('<strong>LinkedIn</strong>');
    expect(email!.html).toContain('Google rejected a post.');
    expect(email!.html).not.toMatch(BROKEN);
  });
});
