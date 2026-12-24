import { describe, expect, it, vi } from 'vitest';

// The audit line follows a change that is already saved, so a failed write must
// not report the change as failed.

vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: () => ({
      insert: () => ({
        throwOnError: async () => {
          throw new Error('audit table unavailable');
        },
      }),
    }),
  }),
}));

const { recordAdminEvent } = await import('@/lib/admin/audit');

describe('recordAdminEvent', () => {
  it('logs and carries on when the audit write fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(recordAdminEvent({ actorUserId: 'u1', action: 'create_brand' })).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });
});
