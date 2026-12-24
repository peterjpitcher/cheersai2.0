import { describe, expect, it, vi } from 'vitest';

const accounts = [
  { id: 'hashed', booking_ingest_secret: null, booking_ingest_secret_hash: 'h' },
  { id: 'older', booking_ingest_secret: 's', booking_ingest_secret_hash: null },
  { id: 'none', booking_ingest_secret: null, booking_ingest_secret_hash: null },
];

vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      const result = { data: table === 'accounts' ? accounts : [], error: null };
      const builder = {
        select: () => builder,
        order: () => builder,
        eq: () => builder,
        range: () => builder,
        then: (resolve: (value: typeof result) => unknown) => resolve(result),
      };
      return builder;
    },
  }),
}));

import { getAdminOverview } from '@/lib/admin/data';

describe('booking key status', () => {
  it('reads as configured from either column', async () => {
    const { brands } = await getAdminOverview();
    expect(brands.map((brand) => [brand.accountId, brand.bookingIngestConfigured])).toEqual([
      ['hashed', true],
      ['older', true],
      ['none', false],
    ]);
  });
});
