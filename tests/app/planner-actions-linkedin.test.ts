import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  approveDraftContent,
  createPlannerContent,
  deletePlannerContent,
  retryPlannerSend,
  updatePlannerContentSchedule,
} from '@/app/(app)/planner/actions';

/** A LinkedIn post or a pin in the planner: scheduled and retried, never given a publish job. */

const CONTENT_ID = '0b6f5f4e-1c2d-4a3b-9e8f-7a6b5c4d3e2f';

const state = vi.hoisted(() => ({
  linkedin: true,
  row: {} as Record<string, unknown>,
  writes: [] as Array<{ table: string; patch: Record<string, unknown> }>,
  tables: [] as string[],
  job: null as null | { id: string; state: string },
}));
const enqueue = vi.hoisted(() => vi.fn());
const retry = vi.hoisted(() => vi.fn(async () => ({ success: true })));

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    accountId: 'account-1',
    features: { linkedin: state.linkedin, pinterest: state.linkedin },
    supabase: {
      from: (table: string) => {
        state.tables.push(table);
        let updating = false;
        const builder = {
          select: () => builder,
          eq: () => builder,
          neq: () => builder,
          in: () => builder,
          is: () => builder,
          gte: () => builder,
          lte: () => builder,
          order: () => builder,
          limit: () => builder,
          returns: () => builder,
          delete: () => builder,
          update: (patch: Record<string, unknown>) => {
              updating = true;
            state.writes.push({ table, patch });
            return builder;
          },
          insert: (patch: Record<string, unknown>) => {
            state.writes.push({ table, patch });
            return builder;
          },
          single: async () => ({ data: { id: 'new-post' }, error: null }),
          maybeSingle: async () => ({
            data: table === 'content_items' ? state.row : table === 'accounts' ? { timezone: 'Europe/London' } : null,
            error: null,
          }),
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ data: updating ? [{ id: 'row' }] : [], error: null }).then(resolve),
        };
        return builder;
      },
    },
  }),
}));
vi.mock('@/lib/billing/entitlement-server', async () => ({
  requireEntitledContext: async () => (await import('@/lib/auth/server')).requireAuthContext(),
}));
vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: enqueue }));
vi.mock('@/lib/publishing/preflight', () => ({ getPublishReadinessIssues: async () => [] }));
vi.mock('@/lib/platform-send/data', () => ({
  listPlatformSendJobsForContent: async () => (state.job ? [state.job] : []),
  retryPlatformSendJob: retry,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const reschedule = () => updatePlannerContentSchedule({ contentId: CONTENT_ID, date: '2099-01-05', time: '11:00' });
const contentWrites = () => state.writes.filter((write) => write.table === 'content_items').map((write) => write.patch);

beforeEach(() => {
  vi.clearAllMocks();
  state.linkedin = true;
  state.writes = [];
  state.tables = [];
  state.job = null;
  state.row = {
    id: CONTENT_ID,
    status: 'draft',
    placement: 'feed',
    platform: 'linkedin',
    campaign_id: null,
    account_id: 'account-1',
    prompt_context: null,
    scheduled_for: null,
  };
});

describe.each(['linkedin', 'pinterest'] as const)('a %s post in the planner', (platform) => {
  beforeEach(() => {
    state.row.platform = platform;
  });

  it('is scheduled on approval with a time and no publish job', async () => {
    await approveDraftContent({ contentId: CONTENT_ID });

    expect(contentWrites()).toEqual([expect.objectContaining({ status: 'scheduled', scheduled_for: expect.any(String) })]);
    expect(state.tables).not.toContain('publish_jobs');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('is rescheduled with no publish job', async () => {
    state.row.status = 'scheduled';

    await expect(reschedule()).resolves.toMatchObject({ ok: true });

    expect(state.tables).not.toContain('publish_jobs');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('queues a failed send again when it is rescheduled', async () => {
    state.row.status = 'failed';
    state.job = { id: 'job-1', state: 'failed' };

    await reschedule();

    expect(retry).toHaveBeenCalledWith('account-1', 'job-1', expect.anything());
  });

  it.each(['uncertain', 'sending', 'sent'])('is left alone by a new time while the send is %s', async (sendState) => {
    state.row.status = 'scheduled';
    state.job = { id: 'job-1', state: sendState };

    await expect(reschedule()).resolves.toHaveProperty('error');
    expect(state.writes).toEqual([]);
    expect(retry).not.toHaveBeenCalled();
  });

  it('is retried by the Retry button, also when unconfirmed', async () => {
    state.job = { id: 'job-1', state: 'uncertain' };

    await expect(retryPlannerSend({ contentId: CONTENT_ID })).resolves.toEqual({ success: true });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each(['sending', 'sent', 'uncertain'])('cannot be cancelled while the send is %s', async (sendState) => {
    state.row.status = 'scheduled';
    state.job = { id: 'job-1', state: sendState };

    await expect(deletePlannerContent({ contentId: CONTENT_ID, onlyIfUnpublished: true })).resolves.toHaveProperty('error');
    expect(state.writes).toEqual([]);
  });

  it('cannot be deleted by any button while it is being sent', async () => {
    state.row.status = 'scheduled';
    state.job = { id: 'job-1', state: 'sending' };

    await expect(deletePlannerContent({ contentId: CONTENT_ID })).resolves.toHaveProperty('error');
    expect(state.writes).toEqual([]);
  });

  it.each(['sent', 'uncertain'])('can still be moved to the trash once %s', async (sendState) => {
    state.job = { id: 'job-1', state: sendState };

    await expect(deletePlannerContent({ contentId: CONTENT_ID })).resolves.toMatchObject({ ok: true });
  });

  it('is refused for a brand with the switch off', async () => {
    state.linkedin = false;
    state.job = { id: 'job-1', state: 'failed' };

    await approveDraftContent({ contentId: CONTENT_ID });
    await expect(reschedule()).resolves.toHaveProperty('error');
    await expect(retryPlannerSend({ contentId: CONTENT_ID })).resolves.toHaveProperty('error');
    await expect(createPlannerContent({ platform, placement: 'feed' })).rejects.toThrow();

    expect(state.writes).toEqual([]);
    expect(retry).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('is never created as a story', async () => {
    await expect(createPlannerContent({ platform, placement: 'story' })).rejects.toThrow();
    expect(state.writes).toEqual([]);
  });
});
