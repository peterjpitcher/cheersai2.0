import { beforeEach, describe, expect, it, vi } from 'vitest';

// The admin overview says when it could not be read, and reads every row.

let failing: string | null = null;
const rows: Record<string, unknown[]> = {};

vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      let range: [number, number] = [0, 999];
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        range: (from: number, to: number) => {
          range = [from, to];
          return builder;
        },
        then: (resolve: (value: unknown) => unknown) =>
          resolve(
            failing === table
              ? { data: null, error: { message: 'connection reset' } }
              : { data: (rows[table] ?? []).slice(range[0], range[1] + 1), error: null },
          ),
      };
      return builder;
    },
  }),
}));

const { getAdminOverview } = await import('@/lib/admin/data');

beforeEach(() => {
  failing = null;
  for (const key of Object.keys(rows)) delete rows[key];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('getAdminOverview', () => {
  it.each(['accounts', 'user_auth_snapshot', 'account_members', 'app_admins', 'subscriptions', 'publish_jobs'])(
    'throws when %s cannot be read',
    async (table) => {
      failing = table;
      await expect(getAdminOverview()).rejects.toMatchObject({ name: 'ReadError' });
    },
  );

  it('reads past the 1,000 row limit of one request', async () => {
    rows.user_auth_snapshot = Array.from({ length: 1501 }, (_, i) => ({ user_id: `u${i}`, email: null }));
    const { users } = await getAdminOverview();
    expect(users).toHaveLength(1501);
  });
});
