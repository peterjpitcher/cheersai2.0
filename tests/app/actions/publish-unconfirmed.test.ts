import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';

const auth = vi.hoisted(() => ({ requireAuthContext: vi.fn(), requireEntitledContext: vi.fn() }));
const readiness = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: auth.requireAuthContext }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: auth.requireEntitledContext }));
vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: readiness }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { answerUnconfirmedSend } from '@/app/actions/publish-unconfirmed';

const CONTENT_ID = '0b6f5f4e-1c2d-4a3b-9e8f-7a6b5c4d3e2f';
const NOW = '2026-10-25T01:30:00.000Z';

let db: ReturnType<typeof filteringDb>;
const post = (): Row => db.tables.content_items![0]!;
const job = (): Row => db.tables.publish_jobs![0]!;
const answer = (value: 'yes' | 'send' | 'leave') => answerUnconfirmedSend({ contentId: CONTENT_ID, answer: value });

function setup(accountId = 'acc-1', status = 'uncertain') {
  db = filteringDb({
    content_items: [
      {
        id: CONTENT_ID, account_id: 'acc-1', platform: 'facebook', placement: 'feed', status: 'publishing',
        scheduled_for: '2026-10-24T17:00:00.000Z', deleted_at: null,
      },
    ],
    publish_jobs: [
      { id: 'job-1', content_item_id: CONTENT_ID, account_id: 'acc-1', status, error_code: 'SEND_UNCONFIRMED', attempt: 2 },
    ],
  });
  const context = { supabase: db.client, accountId, features: {} };
  auth.requireAuthContext.mockResolvedValue(context);
  auth.requireEntitledContext.mockResolvedValue(context);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  vi.clearAllMocks();
  readiness.mockResolvedValue([]);
  setup();
});

describe('answering "Did this post go out?"', () => {
  it('"Yes" marks it posted without sending', async () => {
    await expect(answer('yes')).resolves.toEqual({ success: true });

    expect(job()).toMatchObject({ status: 'succeeded', error_code: null });
    expect(post().status).toBe('posted');
  });

  it.each(['uncertain', 'failed'])('"No, send it" queues the %s job for now, after the same checks as any send', async (status) => {
    setup('acc-1', status);

    await expect(answer('send')).resolves.toEqual({ success: true });

    expect(auth.requireEntitledContext).toHaveBeenCalledWith('publish');
    // The post was approved before: a claim in it was the owner's own choice.
    expect(readiness).toHaveBeenCalledWith(
      expect.objectContaining({ contentId: CONTENT_ID, platform: 'facebook', alreadyApproved: true }),
    );
    expect(job()).toMatchObject({ status: 'queued', attempt: 0, next_attempt_at: NOW, error_code: null });
    expect(post()).toMatchObject({ status: 'queued', scheduled_for: NOW });
  });

  it('pressed twice at once, queues one send', async () => {
    const results = await Promise.all([answer('send'), answer('send')]);

    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(results.find((result) => result.error)?.error).toContain('already been answered');
    expect(db.tables.publish_jobs).toHaveLength(1);
  });

  it('"Leave it" stops asking and sends nothing', async () => {
    await answer('leave');

    expect(job()).toMatchObject({ status: 'failed', error_code: 'SEND_UNCONFIRMED_LEFT', resolved_at: NOW });
    expect(post().status).toBe('failed');
    await expect(answer('send')).resolves.toHaveProperty('error');
    expect(job().status).toBe('failed');
  });

  it('changes nothing when the post is not ready to send', async () => {
    readiness.mockResolvedValue([{ code: 'connection_missing', message: 'Connect Facebook before scheduling this post.' }]);

    await expect(answer('send')).resolves.toEqual({ error: 'Connect Facebook before scheduling this post.' });
    expect(job().status).toBe('uncertain');
    expect(post().status).toBe('publishing');
  });

  it('changes nothing when the brand may not publish', async () => {
    auth.requireEntitledContext.mockRejectedValue(new Error('NOT_ENTITLED'));

    await expect(answer('send')).rejects.toThrow('NOT_ENTITLED');
    expect(job().status).toBe('uncertain');
  });

  it("cannot answer for another brand's post", async () => {
    setup('acc-2');

    await expect(answer('send')).resolves.toEqual({ error: 'That post could not be found.' });
    expect(job().status).toBe('uncertain');
  });

  it('keeps asking when the job cannot be written', async () => {
    db.fail({ table: 'publish_jobs', operation: 'update' });

    await expect(answer('send')).resolves.toHaveProperty('error');
    expect(post().status).toBe('publishing');
    expect(job().status).toBe('uncertain');
  });

  // The server can stop between the two writes. The job is written first, so
  // the sender finds enough to finish the answer.
  const postStatusWrite = (row: Row) => typeof row.status === 'string';

  it.each([
    ['yes', 'succeeded'],
    ['send', 'queued'],
    ['leave', 'failed'],
  ] as const)('"%s" is recorded on the job even when the post cannot then be written', async (value, status) => {
    db.fail({ table: 'content_items', operation: 'update', when: postStatusWrite });

    await expect(answer(value)).resolves.toEqual({ success: true });
    expect(job().status).toBe(status);
    expect(post().status).toBe('publishing');
    if (value === 'send') expect(post().scheduled_for).toBe(NOW);
  });

  it.each(['send', 'leave'] as const)('refuses "%s" for what the platform already accepted', async (value) => {
    job().provider_response = { send: { stage: 'unconfirmed', externalId: 'fb-1' } };

    await expect(answer(value)).resolves.toEqual({ error: 'Facebook accepted this post, so it will not be sent again.' });
    expect(job()).toMatchObject({ status: 'uncertain', error_code: 'SEND_UNCONFIRMED' });
    expect(post().status).toBe('publishing');
  });

  it('"Yes" keeps the accepted id where a saved send keeps it', async () => {
    job().provider_response = { send: { stage: 'unconfirmed', externalId: 'fb-1', publishedAt: NOW } };

    await answer('yes');

    expect(job().provider_response).toEqual({ externalId: 'fb-1', publishedAt: NOW });
  });
});
