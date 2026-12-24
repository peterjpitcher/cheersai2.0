import { describe, expect, it, vi } from 'vitest';

import { getPublicLinkInBioPageData } from '@/lib/link-in-bio/public';

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/library/data', () => ({ normaliseStoragePath: (value: string) => value, resolvePreviewCandidates: () => [] }));
vi.mock('@/lib/management-app/client', () => ({ listManagementEvents: vi.fn(async () => []), getManagementEventDetail: vi.fn() }));

const calls = vi.hoisted(() => [] as Array<{ query: number; method: string; args: unknown[] }>);

vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => {
    let contentQueries = 0;
    return {
      from: (table: string) => {
        const query = table === 'content_items' ? ++contentQueries : 0;
        const single =
          table === 'link_in_bio_profiles'
            ? { account_id: 'account-1', slug: 'the-anchor' }
            : table === 'accounts'
              ? { timezone: 'Europe/London' }
              : null;
        const rows =
          table === 'content_items'
            ? [{ campaign_id: 'c1', scheduled_for: new Date(Date.now() - 3_600_000).toISOString() }]
            : table === 'campaigns'
              ? [{ id: 'c1', name: 'Quiz', campaign_type: 'event', link_in_bio_url: 'https://example.com', account_id: 'account-1', metadata: { startDate: new Date().toISOString().slice(0, 10) } }]
              : [];
        const builder: Record<string, unknown> = {};
        for (const method of ['select', 'eq', 'in', 'is', 'order', 'limit', 'gte', 'lte']) {
          builder[method] = (...args: unknown[]) => {
            if (query) calls.push({ query, method, args });
            return builder;
          };
        }
        builder.maybeSingle = async () => ({ data: single, error: null });
        builder.returns = async () => ({ data: rows, error: null });
        return builder;
      },
      storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
    };
  },
}));

describe('public link page post reads', () => {
  it('leave out binned posts and stay inside the brand that owns the post', async () => {
    await getPublicLinkInBioPageData('the-anchor');

    const queries = [...new Set(calls.map((call) => call.query))];
    expect(queries.length).toBeGreaterThanOrEqual(1);
    for (const query of queries) {
      const made = calls.filter((call) => call.query === query);
      expect(made).toContainEqual({ query, method: 'is', args: ['deleted_at', null] });
      expect(made).toContainEqual({ query, method: 'eq', args: ['account_id', 'account-1'] });
    }
    expect(queries).toHaveLength(2);
  });
});
