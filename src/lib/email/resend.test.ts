import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('resend', () => ({ Resend: class { emails = { send }; } }));
vi.mock('@/env', () => ({ env: { server: { RESEND_API_KEY: 'key', RESEND_FROM: 'from@test.example' } } }));

import { sendEmail } from './resend';

const email = { to: 'owner@pub.test', subject: 'Subject', html: '<p>Body</p>' };

beforeEach(() => {
  vi.clearAllMocks();
  send.mockResolvedValue({ error: null });
});

describe('sendEmail', () => {
  it('passes the idempotency key and a time limit', async () => {
    await sendEmail({ ...email, idempotencyKey: 'notice/1' });

    expect(send).toHaveBeenCalledWith(expect.objectContaining(email), { idempotencyKey: 'notice/1', signal: expect.any(AbortSignal) });
  });

  it('counts a key already used for this email as sent', async () => {
    send.mockResolvedValue({ error: { name: 'invalid_idempotent_request', message: 'Same key, different body' } });

    await expect(sendEmail({ ...email, idempotencyKey: 'notice/1' })).resolves.toBeUndefined();
  });

  it('throws for any other refusal', async () => {
    send.mockResolvedValue({ error: { name: 'concurrent_idempotent_requests', message: 'Still going' } });

    await expect(sendEmail({ ...email, idempotencyKey: 'notice/1' })).rejects.toThrow('Still going');
  });
});
