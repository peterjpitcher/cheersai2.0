import { beforeEach, describe, expect, it, vi } from 'vitest';

// Database wording goes to the log; the owner gets a plain sentence.

const failure = { data: null, error: { message: 'permission denied for table media_assets', code: '42501' } };
const builder: Record<string, unknown> = {};
for (const name of ['select', 'eq', 'update', 'delete']) builder[name] = () => builder;
builder.maybeSingle = async () => failure;
builder.then = (resolve: (value: unknown) => unknown) => resolve(failure);
const context = { supabase: { from: () => builder }, accountId: 'a1' };

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => context }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { updateMediaTags } = await import('@/app/actions/media');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('media actions when the database fails', () => {
  it('never shows the database message', async () => {
    const result = await updateMediaTags('m1', ['Food']);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain('permission denied');
    expect(console.error).toHaveBeenCalled();
  });
});
