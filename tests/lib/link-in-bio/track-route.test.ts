import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BRAND_A, BRAND_B, TILE_A, TILE_B, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;
let pending: Array<() => unknown> = [];
let events: Array<{ id: string; name: string }> = [];
let feedFailed = false;
let allowed = true;
let missingColumn = false;

vi.mock('@/env', () => ({ env: { server: { TOKEN_VAULT_KEY: 'ab'.repeat(32) }, client: {} } }));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (work: () => unknown) => { pending.push(work); },
}));
vi.mock('next/cache', () => ({ unstable_cache: (load: () => unknown) => load, revalidateTag: vi.fn() }));
vi.mock('@/lib/link-in-bio/public', () => ({
  getPublicWebsiteEvents: async () => events,
  loadWebsiteEvents: async () => ({ events, failed: feedFailed }),
}));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => ({
    from: (table: string) => {
      const builder = db.client.from(table);
      if (table !== 'link_in_bio_clicks' || !missingColumn) return builder;
      return {
        insert: (row: Record<string, unknown>) =>
          'link_label' in row
            ? Promise.resolve({ error: { code: 'PGRST204', message: "Could not find the 'link_label' column" } })
            : builder.insert(row),
      };
    },
  }),
  createServiceSupabaseClient: () => ({
    rpc: async () => ({ data: [{ allowed, resets_at: new Date(Date.now() + 60_000).toISOString() }], error: null }),
  }),
}));

const { POST } = await import('@/app/api/link-page/track/route');

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Instagram 360.0';

async function post(body: unknown, userAgent = BROWSER): Promise<number> {
  const response = await POST(new Request('https://app.example/api/link-page/track', {
    method: 'POST',
    headers: { 'user-agent': userAgent, 'x-real-ip': '203.0.113.7' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  const work = pending;
  pending = [];
  for (const job of work) await job();
  return response.status;
}

const tap = (kind: string, id?: string) => post({ slug: 'brand-a', type: 'tap', kind, id });
const rows = () => db.writes.map((write) => write.row);

beforeEach(() => {
  pending = [];
  events = [{ id: 'e1', name: 'Quiz night' }];
  feedFailed = false;
  allowed = true;
  missingColumn = false;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createLinkInBioDb({
    link_in_bio_profiles: [
      { id: 'profile-a', account_id: BRAND_A, slug: 'brand-a', is_published: true, booking_url: 'https://example.com/book', facebook_url: 'https://facebook.com/a', menu_url: null },
      { id: 'profile-b', account_id: BRAND_B, slug: 'brand-b', is_published: false, booking_url: 'https://example.com/book' },
    ],
    link_in_bio_tiles: [
      { id: TILE_A, account_id: BRAND_A, title: 'Private hire' },
      { id: TILE_B, account_id: BRAND_B, title: 'Theirs' },
    ],
  });
});

describe('counting endpoint', () => {
  it('counts a view with the referrer, storing nothing about the visitor', async () => {
    expect(await post({ slug: 'brand-a', type: 'view', referrer: 'https://l.instagram.com/' })).toBe(204);
    expect(rows()).toEqual([{ profile_id: 'profile-a', referrer: 'l.instagram.com' }]);
  });

  it('labels taps from the fixed list or the page itself', async () => {
    await tap('book');
    await tap('tile', TILE_A);
    await tap('event', 'e1');
    await tap('social', 'facebook');

    expect(rows().map((row) => [row.click_type, row.link_label, row.tile_id])).toEqual([
      ['book', 'Book a table', null],
      ['tile', 'Private hire', TILE_A],
      ['event', 'Quiz night', null],
      ['social', 'Facebook', null],
    ]);
  });

  it.each([
    ['a button the page does not have', () => tap('menu')],
    ["another brand's tile", () => tap('tile', TILE_B)],
    ['an event that is not listed', () => tap('event', 'invented')],
    ['an unpublished page', () => post({ slug: 'brand-b', type: 'tap', kind: 'book' })],
    ['a robot', () => post({ slug: 'brand-a', type: 'view' }, 'facebookexternalhit/1.1')],
    ['a browser with no screen', () => post({ slug: 'brand-a', type: 'view' }, 'Mozilla/5.0 HeadlessChrome/130')],
  ])('counts nothing for %s', async (_what, send) => {
    await send();
    expect(rows()).toEqual([]);
  });

  it.each([
    ['not JSON', 'nope', 400],
    ['an unknown kind', { slug: 'brand-a', type: 'tap', kind: 'free text' }, 400],
    ['an oversized body', 'x'.repeat(3000), 413],
  ])('refuses %s', async (_what, body, status) => {
    expect(await post(body)).toBe(status);
    expect(rows()).toEqual([]);
  });

  it.each([
    ['failed', true, 1],
    ['lists nothing', false, 0],
  ])('counts an unnamed event tap only when the feed has %s', async (_what, failed, counted) => {
    events = [];
    feedFailed = failed;
    await tap('event', 'anything');
    expect(rows()).toHaveLength(counted);
  });

  it('stops counting an address over the limit', async () => {
    allowed = false;
    expect(await tap('book')).toBe(204);
    expect(rows()).toEqual([]);
  });

  it('still counts the tap before the label column exists', async () => {
    missingColumn = true;
    await tap('book');
    expect(rows()).toEqual([{ profile_id: 'profile-a', tile_id: null, click_type: 'book', referrer: null }]);
  });

  it('answers normally when the database is down', async () => {
    db.fail('link_in_bio_profiles');
    expect(await tap('book')).toBe(204);
    expect(rows()).toEqual([]);
  });
});
