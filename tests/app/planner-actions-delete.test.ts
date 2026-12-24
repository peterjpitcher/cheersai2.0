import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireAuthContextMock = vi.fn();
const revalidatePathMock = vi.fn();

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: requireAuthContextMock,
}));

vi.mock('@/lib/publishing/queue', () => ({
  enqueueAndDispatch: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: revalidatePathMock,
}));

type QueryResult = { data?: unknown; error?: unknown };

/**
 * Each table answers its reads from its own queue (the last answer repeats), and
 * every write reports one changed row, so a test states only what was read.
 */
function createSupabaseMock(reads: Record<string, QueryResult[]>) {
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const cursors: Record<string, number> = {};

  function nextRead(table: string): QueryResult {
    const queue = reads[table] ?? [];
    const index = cursors[table] ?? 0;
    cursors[table] = index + 1;
    return queue[Math.min(index, queue.length - 1)] ?? { data: null, error: null };
  }

  function createBuilder(table: string): Record<string, unknown> {
    const builder: Record<string, unknown> = {};
    let writing = false;

    for (const method of ['select', 'update', 'delete', 'insert', 'eq', 'in', 'filter', 'contains', 'is', 'not', 'limit', 'returns']) {
      builder[method] = vi.fn((...args: unknown[]) => {
        calls.push({ table, method, args });
        if (method === 'update' || method === 'delete' || method === 'insert') writing = true;
        return builder;
      });
    }

    const settle = () => (writing ? { data: [{ id: 'row' }], error: null } : nextRead(table));
    builder.maybeSingle = vi.fn(() => Promise.resolve(settle()));
    builder.then = vi.fn((resolve, reject) => Promise.resolve(settle()).then(resolve, reject));

    return builder;
  }

  return { supabase: { from: vi.fn((table: string) => createBuilder(table)) }, calls };
}

describe('planner delete/restore tournament sync', () => {
  const contentId = '11111111-1111-4111-8111-111111111111';
  const fixtureId = '22222222-2222-4222-8222-222222222222';
  const tournamentId = '33333333-3333-4333-8333-333333333333';
  const promptContext = {
    source: 'tournament',
    tournament_fixture_id: fixtureId,
    tournament_id: tournamentId,
  };

  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
    revalidatePathMock.mockReset();
  });

  it('marks a tournament fixture ungenerated when its last active planner post is trashed', async () => {
    const { supabase, calls } = createSupabaseMock({
      content_items: [
        {
          data: {
            id: contentId,
            account_id: 'account-1',
            status: 'scheduled',
            scheduled_for: '2026-06-11T19:00:00.000Z',
            placement: 'feed',
            platform: 'facebook',
            deleted_at: null,
            prompt_context: promptContext,
          },
          error: null,
        },
        { data: [], error: null }, // the posts still covering the fixture
      ],
      publish_jobs: [{ data: [], error: null }],
    });


    requireAuthContextMock.mockResolvedValue({
      accountId: 'account-1',
      supabase,
    });

    const { deletePlannerContent } = await import('@/app/(app)/planner/actions');
    await deletePlannerContent({ contentId });

    const fixtureUpdate = calls.find(
      (call) => call.table === 'tournament_fixtures' && call.method === 'update',
    );

    expect(fixtureUpdate?.args[0]).toEqual(expect.objectContaining({
      content_generated: false,
      updated_at: expect.any(String),
    }));
    expect(calls).toContainEqual({
      table: 'content_items',
      method: 'is',
      args: ['deleted_at', null],
    });
    expect(revalidatePathMock).toHaveBeenCalledWith(`/tournaments/${tournamentId}`);
  });

  it('marks a tournament fixture generated again when a trashed tournament post is restored', async () => {
    const { supabase, calls } = createSupabaseMock({
      content_items: [
        {
          data: {
            id: contentId,
            account_id: 'account-1',
            status: 'draft',
            scheduled_for: '2026-06-11T19:00:00.000Z',
            placement: 'feed',
            platform: 'facebook',
            deleted_at: '2026-05-23T17:00:00.000Z',
            prompt_context: promptContext,
          },
          error: null,
        },
        { data: [{ id: contentId }], error: null },
      ],
    });


    requireAuthContextMock.mockResolvedValue({
      accountId: 'account-1',
      supabase,
    });

    const { restorePlannerContent } = await import('@/app/(app)/planner/actions');
    await restorePlannerContent({ contentId });

    const fixtureUpdate = calls.find(
      (call) => call.table === 'tournament_fixtures' && call.method === 'update',
    );

    expect(fixtureUpdate?.args[0]).toEqual(expect.objectContaining({
      content_generated: true,
      updated_at: expect.any(String),
    }));
    expect(revalidatePathMock).toHaveBeenCalledWith(`/tournaments/${tournamentId}`);
  });

  it('archives a failed post by resolving jobs, trashing content, and dismissing alerts', async () => {
    const { supabase, calls } = createSupabaseMock({
      content_items: [
        { data: { id: contentId, account_id: 'account-1', status: 'failed', deleted_at: null, prompt_context: null }, error: null },
      ],
    });


    requireAuthContextMock.mockResolvedValue({
      accountId: 'account-1',
      supabase,
    });

    const { archivePlannerFailure } = await import('@/app/(app)/planner/actions');
    await archivePlannerFailure({ contentId });

    const contentUpdate = calls.find(
      (call) => call.table === 'content_items' && call.method === 'update',
    );
    const jobUpdate = calls.find(
      (call) => call.table === 'publish_jobs' && call.method === 'update',
    );
    const notificationUpdate = calls.find(
      (call) => call.table === 'notifications' && call.method === 'update',
    );

    expect(contentUpdate?.args[0]).toEqual(expect.objectContaining({
      deleted_at: expect.any(String),
      updated_at: expect.any(String),
    }));
    expect(jobUpdate?.args[0]).toEqual(expect.objectContaining({
      resolved_at: expect.any(String),
      resolution_kind: 'user_archived_failure',
      next_attempt_at: null,
    }));
    expect(notificationUpdate?.args[0]).toEqual(expect.objectContaining({
      read_at: expect.any(String),
      dismissed_at: expect.any(String),
    }));
    expect(calls).toContainEqual({
      table: 'publish_jobs',
      method: 'is',
      args: ['resolved_at', null],
    });
    expect(calls).toContainEqual({
      table: 'notifications',
      method: 'filter',
      args: ['metadata->>contentId', 'eq', contentId],
    });
  });
});

describe('deletePlannerContent', () => {
  const contentId = '44444444-4444-4444-8444-444444444444';
  const liveRow = (status: string) => ({
    id: contentId,
    account_id: 'account-1',
    status,
    scheduled_for: '2026-09-28T11:00:00.000Z',
    placement: 'feed',
    platform: 'facebook',
    deleted_at: null,
    prompt_context: null,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  async function remove(status: string, jobs: QueryResult[], onlyIfUnpublished?: boolean) {
    const { supabase, calls } = createSupabaseMock({ content_items: [{ data: liveRow(status), error: null }], publish_jobs: jobs });
    requireAuthContextMock.mockResolvedValue({ supabase, accountId: 'account-1' });
    const { deletePlannerContent } = await import('@/app/(app)/planner/actions');
    const result = await deletePlannerContent({ contentId, ...(onlyIfUnpublished ? { onlyIfUnpublished } : {}) });
    const writes = calls.filter((call) => ['update', 'delete', 'insert'].includes(call.method));
    return { result, calls, writes };
  }

  const jobsOf = (...statuses: string[]): QueryResult => ({ data: statuses.map((status, i) => ({ id: `job-${i}`, status })), error: null });

  const SENDING = 'This post is being sent right now. Wait a minute, then check the planner.';

  it.each([
    ['publishing post', 'publishing', 'queued', SENDING],
    ['post whose job the sender has taken', 'scheduled', 'in_progress', SENDING],
    ['post whose job may already have gone out', 'scheduled', 'uncertain', 'We could not confirm whether this post went out. Open it and answer the question first.'],
  ])('refuses a %s for every caller and writes nothing', async (_label, status, job, message) => {
    for (const onlyIfUnpublished of [undefined, true]) {
      const { result, writes } = await remove(status, [jobsOf(job)], onlyIfUnpublished);
      expect(result).toEqual({ error: message });
      expect(writes).toEqual([]);
    }
  });

  it('will not cancel a post that has gone out', async () => {
    const { result, writes } = await remove('posted', [jobsOf('succeeded')], true);

    expect(result).toEqual({ error: 'This post has already been published, so it can no longer be changed.' });
    expect(writes).toEqual([]);
  });

  it('hides a posted item, says so, and keeps the record of the send', async () => {
    const { result, calls } = await remove('posted', [jobsOf('succeeded')]);

    expect(result).toMatchObject({ ok: true, posted: true });
    // Only jobs that sent nothing may be removed.
    expect(calls).toContainEqual({ table: 'publish_jobs', method: 'in', args: ['status', ['queued', 'scheduled', 'pending', 'failed', 'held']] });
  });

  it('deletes a waiting post, writing only while it is still in a deletable status', async () => {
    const { result, calls } = await remove('scheduled', [jobsOf('queued'), jobsOf()]);

    expect(result).toMatchObject({ ok: true, posted: false });
    expect(calls).toContainEqual({ table: 'content_items', method: 'is', args: ['deleted_at', null] });
    expect(calls.find((call) => call.table === 'content_items' && call.method === 'in')?.args[1]).not.toContain('publishing');
  });

  it('puts the post back when the sender takes its job during the delete', async () => {
    const { result, calls } = await remove('scheduled', [jobsOf('queued'), jobsOf('in_progress')]);

    expect(result).toEqual({ error: 'This post is being sent right now. Wait a minute, then check the planner.' });
    expect(calls).toContainEqual({ table: 'content_items', method: 'update', args: [expect.objectContaining({ deleted_at: null })] });
  });
});
