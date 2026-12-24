import { describe, expect, it, vi } from 'vitest';

const warn = vi.fn();
const state = vi.hoisted(() => ({ code: 'XX000' }));

vi.mock('@/lib/logging', () => ({ createLogger: () => ({ warn: (...args: unknown[]) => warn(...args), error: vi.fn(), info: vi.fn() }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: async () => {
    const chain: Record<string, unknown> = {
      returns: async () => ({ data: null, error: { message: 'read timed out', code: state.code } }),
    };
    for (const method of ['select', 'in', 'order']) chain[method] = () => chain;
    return { from: () => chain };
  },
}));
vi.mock('@/lib/supabase/service', () => ({ tryCreateServiceSupabaseClient: () => ({}) }));

import { resolveThumbnails } from '@/lib/media/resolve-thumbnails';

describe('preview pictures when the reads fail', () => {
  it('logs each failed read and returns no pictures', async () => {
    warn.mockClear();
    state.code = 'XX000';
    await expect(resolveThumbnails(['content-1'], { accountId: 'account-1' })).resolves.toEqual(new Map());
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      'could not read post attachments for previews',
      'could not read post wording for previews',
    ]);
  });

  it('stays quiet about a table this database does not have', async () => {
    warn.mockClear();
    state.code = '42P01';
    await resolveThumbnails(['content-1'], { accountId: 'account-1' });
    expect(warn).not.toHaveBeenCalled();
  });
});
