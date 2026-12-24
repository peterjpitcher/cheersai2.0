import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const result = vi.hoisted(() => ({ value: { data: [] as unknown[], count: 0 as number | null, error: null as unknown } }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => {
    const query: Record<string, unknown> = {};
    for (const method of ['from', 'select', 'eq', 'gte', 'order']) query[method] = () => query;
    query.limit = async () => result.value;
    return query;
  },
}));

import { MetaBookingsWarning } from '@/features/notifications/meta-bookings-warning';

async function render(value: typeof result.value): Promise<string> {
  result.value = value;
  const node = await MetaBookingsWarning();
  return node ? renderToStaticMarkup(node) : '';
}

describe('MetaBookingsWarning', () => {
  it('shows nothing when every booking got through', async () => {
    expect(await render({ data: [], count: 0, error: null })).toBe('');
  });

  it.each([
    ['Error validating access token (code 190)', 'Save a new one in Settings.'],
    [null, 'Meta refused them.'],
  ])('counts the refused bookings and says what to do (%s)', async (capiError, advice) => {
    const html = await render({ data: [{ capi_error: capiError }], count: 3, error: null });
    expect(html).toContain('Bookings not sent to Meta: 3');
    expect(html).toContain(advice);
    expect(html).not.toMatch(/undefined|NaN|Invalid Date/);
  });

  it('says it could not check rather than showing nothing', async () => {
    expect(await render({ data: [], count: null, error: { message: 'down' } })).toContain('We could not check');
  });
});
