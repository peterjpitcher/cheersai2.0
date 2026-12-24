import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendEmail = vi.hoisted(() => vi.fn());
const logAdminEvent = vi.hoisted(() => vi.fn());
const envState = vi.hoisted(() => ({ server: { OPERATOR_ALERT_EMAIL: 'ops@test.example' as string | undefined } }));

vi.mock('@/env', () => ({ env: envState }));
vi.mock('@/lib/email/resend', () => ({ sendEmail }));
vi.mock('@/lib/admin/audit', () => ({ logAdminEvent }));

import type { SupabaseClient } from '@supabase/supabase-js';

import { recordPublishQueueVersion, watchPublishQueueHeartbeat } from '@/lib/notifications/publish-queue-watch';

interface State {
  lastRunAt: string | null;
  lastAlertAt?: string;
  failing?: string;
}

function service({ lastRunAt, lastAlertAt, failing }: State) {
  return {
    from(table: string) {
      let after = 0;
      const builder: Record<string, unknown> = {
        maybeSingle: async () => {
          if (table === failing) return { data: null, error: { message: 'connection reset' } };
          if (table === 'worker_heartbeats') return { data: lastRunAt ? { last_run_at: lastRunAt } : null, error: null };
          const recent = lastAlertAt && Date.parse(lastAlertAt) > after;
          return { data: recent ? { id: 'audit-1' } : null, error: null };
        },
      };
      for (const method of ['select', 'eq', 'limit']) builder[method] = () => builder;
      builder.gt = (_column: string, value: string) => ((after = Date.parse(value)), builder);
      return builder;
    },
  } as never;
}

const NOW = new Date('2026-12-24T18:00:00.000Z');
const email = (): { to: string; subject: string; html: string; required?: boolean } => sendEmail.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  envState.server.OPERATOR_ALERT_EMAIL = 'ops@test.example';
});

describe('publish queue heartbeat watch', () => {
  it('does nothing while the last successful run is within 10 minutes', async () => {
    await expect(watchPublishQueueHeartbeat(service({ lastRunAt: '2026-12-24T17:50:00.000Z' }), NOW)).resolves.toBe('healthy');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('emails the operator, in plain words and London time, and records it', async () => {
    await expect(watchPublishQueueHeartbeat(service({ lastRunAt: '2026-12-24T17:45:00.000Z' }), NOW)).resolves.toBe('alerted');

    expect(email().to).toBe('ops@test.example');
    expect(email().required).toBe(true);
    expect(email().subject).toBe('[Cheers operator] Facebook and Instagram posting may have stopped');
    expect(email().html).toContain('The last successful run was on Thursday 24 December 2026 at 17:45 GMT, 15 minutes ago.');
    expect(`${email().subject}${email().html}`).not.toMatch(/undefined|null|Invalid Date|NaN/);
    expect(logAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'operator_publish_queue_stale_alert' }));
  });

  it.each([
    ['the clocks going back', '2026-10-25T00:55:00.000Z', '2026-10-25T01:10:00.000Z', 'Sunday 25 October 2026 at 01:55 BST, 15 minutes ago'],
    ['the clocks going forward', '2027-03-28T00:55:00.000Z', '2027-03-28T01:10:00.000Z', 'Sunday 28 March 2027 at 00:55 GMT, 15 minutes ago'],
  ])('counts real minutes across %s', async (_name, lastRunAt, now, wording) => {
    await watchPublishQueueHeartbeat(service({ lastRunAt }), new Date(now));
    expect(email().html).toContain(wording);
  });

  it('says so when no run has ever been recorded', async () => {
    await watchPublishQueueHeartbeat(service({ lastRunAt: null }), NOW);
    expect(email().html).toContain('No successful run has been recorded.');
    expect(email().html).not.toMatch(/undefined|null|Invalid Date|NaN/);
  });

  it('emails at most once an hour', async () => {
    const lastRunAt = '2026-12-24T15:00:00.000Z';
    await expect(
      watchPublishQueueHeartbeat(service({ lastRunAt, lastAlertAt: '2026-12-24T17:01:00.000Z' }), NOW),
    ).resolves.toBe('already_alerted');
    expect(sendEmail).not.toHaveBeenCalled();

    await expect(
      watchPublishQueueHeartbeat(service({ lastRunAt, lastAlertAt: '2026-12-24T16:59:00.000Z' }), NOW),
    ).resolves.toBe('alerted');
  });

  it.each(['worker_heartbeats', 'admin_audit'])('throws, and does not call it healthy, when %s cannot be read', async (failing) => {
    await expect(
      watchPublishQueueHeartbeat(service({ lastRunAt: '2026-12-24T15:00:00.000Z', failing }), NOW),
    ).rejects.toThrow('connection reset');
  });

  it('throws when there is no operator address, and records nothing when the send fails', async () => {
    const stale = service({ lastRunAt: '2026-12-24T15:00:00.000Z' });
    envState.server.OPERATOR_ALERT_EMAIL = undefined;
    await expect(watchPublishQueueHeartbeat(stale, NOW)).rejects.toThrow('OPERATOR_ALERT_EMAIL');

    envState.server.OPERATOR_ALERT_EMAIL = 'ops@test.example';
    sendEmail.mockRejectedValueOnce(new Error('rate limited'));
    await expect(watchPublishQueueHeartbeat(stale, NOW)).rejects.toThrow('rate limited');
    expect(logAdminEvent).not.toHaveBeenCalled();
  });
});

describe('recording the version that answered', () => {
  function store(held: Record<string, unknown> | null) {
    const upsert = vi.fn(async () => ({ error: null }));
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: held ? { metadata: held } : null, error: null }),
      upsert,
    };
    return { client: { from: () => chain } as unknown as SupabaseClient, upsert };
  }

  it('writes nothing while the same version keeps answering', async () => {
    const { client, upsert } = store({ running: 'v2', expected: 'v2', mismatchSince: null });

    await recordPublishQueueVersion(client, 'v2', 'v2', NOW);

    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing is held yet', null],
    ['another version answered before', { running: 'v1', expected: 'v2', mismatchSince: NOW.toISOString() }],
    ['the app now expects another', { running: 'v2', expected: 'v1', mismatchSince: NOW.toISOString() }],
  ])('writes when %s', async (_case, held) => {
    const { client, upsert } = store(held);

    await recordPublishQueueVersion(client, 'v2', 'v2', NOW);

    expect(upsert).toHaveBeenCalledOnce();
  });
});
