import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BRAND_A, BRAND_B, TILE_A, TILE_B, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;
const hits = new Map<string, number>();
const rpc = vi.fn();

vi.mock('@/env', () => ({ env: { server: { TOKEN_VAULT_KEY: 'ab'.repeat(32) }, client: {} } }));
vi.mock('@/lib/auth/alerts', () => ({ reportAuthFailure: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => db.client,
  createServiceSupabaseClient: () => ({ rpc }),
}));
const requestHeaders = vi.fn(async () => new Headers({ 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7' }));
vi.mock('next/headers', () => ({ headers: () => requestHeaders() }));

const { trackTileClick } = await import('@/lib/link-in-bio/click-tracking');
const { recordPageView } = await import('@/lib/link-in-bio/tracking');

const viewPage = (slug: string) => recordPageView({ slug, referrer: null, ip: '203.0.113.7' });

beforeEach(() => {
  hits.clear();
  rpc.mockReset();
  rpc.mockImplementation(async (_name: string, args: { p_key: string; p_limit: number }) => {
    const count = (hits.get(args.p_key) ?? 0) + 1;
    hits.set(args.p_key, count);
    return { data: [{ allowed: count <= args.p_limit, resets_at: new Date(Date.now() + 60_000).toISOString() }], error: null };
  });
  db = createLinkInBioDb({
    link_in_bio_profiles: [
      { id: 'profile-a', account_id: BRAND_A, slug: 'brand-a', is_published: true },
      { id: 'profile-b', account_id: BRAND_B, slug: 'brand-b', is_published: false },
    ],
    link_in_bio_tiles: [
      { id: TILE_A, account_id: BRAND_A },
      { id: TILE_B, account_id: BRAND_B },
    ],
  });
});

describe('counting taps and views', () => {
  it("counts a tap on the page's own tile and a view, with a capped referrer", async () => {
    await trackTileClick('brand-a', TILE_A, 'r'.repeat(900));
    await viewPage('brand-a');

    expect(db.writes.map((write) => write.table)).toEqual(['link_in_bio_clicks', 'link_in_bio_page_views']);
    expect(db.writes[0]?.row).toMatchObject({ profile_id: 'profile-a', tile_id: TILE_A });
    expect(String(db.writes[0]?.row.referrer)).toHaveLength(500);
  });

  it("does not count another brand's tile on this page", async () => {
    await trackTileClick('brand-a', TILE_B, null);
    expect(db.writes).toEqual([]);
  });

  it('does not count anything on an unpublished or unknown page', async () => {
    await trackTileClick('brand-b', TILE_B, null);
    await viewPage('brand-b');
    await viewPage('nobody-here');
    expect(db.writes).toEqual([]);
  });

  it('refuses a malformed address or tile id before any lookup', async () => {
    await trackTileClick('brand-a', 'not-a-uuid', null);
    await viewPage('x'.repeat(500));
    expect(rpc).not.toHaveBeenCalled();
    expect(db.reads).toEqual([]);
  });

  it('stops at 60 a minute from one address, taps and views together', async () => {
    for (let i = 0; i < 40; i += 1) {
      await viewPage('brand-a');
      await trackTileClick('brand-a', TILE_A, null);
    }
    expect(db.writes).toHaveLength(60);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_limit: 60, p_window_seconds: 60 });
  });

  it.each([
    ['the limiter cannot answer', () => rpc.mockResolvedValue({ data: null, error: { message: 'down' } })],
    ['the database is down', () => db.fail('link_in_bio_profiles')],
    ['the request cannot be read and the limiter throws', () => {
      requestHeaders.mockRejectedValueOnce(new Error('no request'));
      rpc.mockRejectedValue(new Error('down'));
    }],
  ])('skips the count without an error when %s', async (_when, breakIt) => {
    breakIt();
    await expect(trackTileClick('brand-a', TILE_A, null)).resolves.toBeUndefined();
    await expect(viewPage('brand-a')).resolves.toBeUndefined();
    expect(db.writes).toEqual([]);
  });
});
