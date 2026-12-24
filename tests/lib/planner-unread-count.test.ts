import { beforeEach, describe, expect, it, vi } from 'vitest';

const answer = vi.hoisted(() => ({ current: { count: 0 as number | null, error: null as { message: string; code?: string } | null } }));

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => {
    const query: Record<string, unknown> = {};
    for (const step of ['select', 'eq', 'is', 'or']) query[step] = () => query;
    query.gte = () => Promise.resolve(answer.current);
    return { accountId: 'a1', supabase: { from: () => query } };
  },
}));

import { getUnreadNotificationCount } from '@/lib/planner/notifications';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the unread count', () => {
  it('is the number the database gives', async () => {
    answer.current = { count: 3, error: null };
    await expect(getUnreadNotificationCount()).resolves.toBe(3);
  });

  it('fails when the read fails, and never answers none', async () => {
    answer.current = { count: null, error: { message: 'connection lost', code: '08006' } };
    await expect(getUnreadNotificationCount()).rejects.toMatchObject({ message: 'connection lost' });
  });

  it('is none where the table does not exist yet', async () => {
    answer.current = { count: null, error: { message: 'relation "notifications" does not exist', code: '42P01' } };
    await expect(getUnreadNotificationCount()).resolves.toBe(0);
  });
});
