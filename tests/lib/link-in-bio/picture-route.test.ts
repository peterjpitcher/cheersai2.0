import sharp from 'sharp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ASSET_A, ASSET_B, BRAND_A, BRAND_B, TILE_A, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;
let png: Buffer;
let visitorIp = '203.0.113.7';
const limiter = vi.fn(async (): Promise<{ status: string }> => ({ status: 'allowed' }));
const downloads: string[] = [];
const fetched: string[] = [];

vi.mock('@/env', () => ({
  env: {
    server: { MANAGEMENT_ARTWORK_ORIGINS: 'https://pictures.example', TOKEN_VAULT_KEY: 'ab'.repeat(32) },
    client: { NEXT_PUBLIC_SITE_URL: 'https://app.example' },
  },
}));
vi.mock('@/lib/auth/rate-limit', () => ({
  consumeAuthRateLimit: (...args: unknown[]) => limiter(...(args as [])),
  clientIpFromHeaders: () => visitorIp,
}));
vi.mock('next/cache', () => ({ unstable_cache: (load: () => unknown) => load, revalidateTag: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => ({
    ...db.client,
    storage: {
      from: () => ({
        download: async (path: string) => {
          downloads.push(path);
          return { data: new Blob([new Uint8Array(png)]), error: null };
        },
      }),
    },
  }),
}));

const { GET } = await import('@/app/api/link-page/image/route');
const { pictureUrl } = await import('@/lib/link-in-bio/pictures');

const get = (url: string) => GET(new Request(`https://app.example${url}`));
const LOGO = `${BRAND_A}/logo.png`;
const HERO = `${BRAND_A}/${ASSET_A}/a.jpg`;
const hero = () => pictureUrl('brand-a', 'hero', { path: HERO }, 720);

function seed(profile: Record<string, unknown> = {}) {
  db = createLinkInBioDb({
    link_in_bio_profiles: [
      { account_id: BRAND_A, slug: 'brand-a', is_published: true, logo_url: LOGO, hero_media_id: ASSET_A, theme: {}, ...profile },
    ],
    link_in_bio_tiles: [{ id: TILE_A, account_id: BRAND_A, enabled: true, media_asset_id: ASSET_B, title: 'Hire', cta_label: 'Go' }],
  });
}

beforeAll(async () => {
  png = await sharp({ create: { width: 1600, height: 1600, channels: 3, background: '#a57626' } }).png().toBuffer();
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  downloads.length = 0;
  fetched.length = 0;
  limiter.mockReset();
  visitorIp = '203.0.113.7';
  limiter.mockResolvedValue({ status: 'allowed' });
  seed();
});

describe('resized pictures for a public page', () => {
  it('serves a smaller WebP copy that can be kept for a year', async () => {
    const response = await get(hero());

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    // Kept a long time by the browser, a day by the shared cache.
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=31536000, s-maxage=86400, stale-while-revalidate=86400, immutable',
    );
    const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect(meta.width).toBe(720);
    expect(downloads).toEqual([HERO]);
  });

  it('serves a format link previews can read at share size', async () => {
    const response = await get(pictureUrl('brand-a', 'logo', { path: LOGO }, 1200));
    expect(response.headers.get('content-type')).toBe('image/jpeg');
  });

  it.each([
    ['an unlisted width', () => hero().replace('w=720', 'w=721'), 400],
    ['an extra parameter', () => `${hero()}&x=1`, 400],
    ['a path instead of a place on the page', () => hero().replace('pic=hero', `pic=${encodeURIComponent(HERO)}`), 400],
    ['an old version', () => hero().replace(/v=[^&]+/, 'v=0000000000000000'), 404],
    ['a page that does not exist', () => hero().replace('page=brand-a', 'page=brand-z'), 404],
    ["another brand's picture on a tile", () => pictureUrl('brand-a', `tile-${TILE_A}`, { path: `${BRAND_B}/${ASSET_B}/b.jpg` }, 200), 404],
  ])('refuses %s without reading storage', async (_what, url, status) => {
    const response = await get(url());
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(downloads).toEqual([]);
  });

  it.each([
    ['an encoded value', (url: string) => url.replace('brand-a', 'brand%2Da')],
    ['an encoded name', (url: string) => url.replace('page=', 'p%61ge=')],
    ['reordered parameters', (url: string) => {
      const [path, query] = url.split('?') as [string, string];
      return `${path}?${query.split('&').reverse().join('&')}`;
    }],
    ['a trailing separator', (url: string) => `${url}&`],
  ])('accepts one spelling of an address only, refusing %s', async (_what, respell) => {
    const response = await get(respell(hero()));
    expect(response.status).toBe(400);
    expect(downloads).toEqual([]);
  });

  it.each(['campaign-c1', 'event-e1'])('refuses a made-up version for %s without any lookup', async (slot) => {
    const url = pictureUrl('brand-a', slot, { path: HERO }, 200).replace(/v=[^&]+/, `v=${'0'.repeat(32)}`);
    expect((await get(url)).status).toBe(404);
    expect(db.reads).toEqual([]);
  });

  it('limits how often one address can make the server resize', async () => {
    limiter.mockResolvedValue({ status: 'limited' });
    const response = await get(hero());
    expect(response.status).toBe(429);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(db.reads).toEqual([]);
    expect(limiter).toHaveBeenCalledWith('link_in_bio_picture', { email: '', ip: '203.0.113.7' });
  });

  it('still serves the picture when the limiter cannot answer', async () => {
    limiter.mockRejectedValue(new Error('down'));
    expect((await get(hero())).status).toBe(200);
  });

  it('does not count visitors with no known address against each other', async () => {
    visitorIp = 'unknown';
    limiter.mockResolvedValue({ status: 'limited' });
    expect((await get(hero())).status).toBe(200);
    expect(limiter).not.toHaveBeenCalled();
  });

  it('refuses a picture once the brand is closed', async () => {
    const url = hero();
    db.tables.accounts = [{ id: BRAND_A, archived_at: '2026-12-01T00:00:00Z' }];
    expect((await get(url)).status).toBe(404);
  });

  it('refuses a picture once the page is unpublished', async () => {
    const url = hero();
    seed({ is_published: false });
    expect((await get(url)).status).toBe(404);
    expect(downloads).toEqual([]);
  });

  it('refuses a picture that has been taken off the page', async () => {
    const url = hero();
    seed({ hero_media_id: null });
    expect((await get(url)).status).toBe(404);
  });

  it('fetches a web picture only from an allowed host, and never follows a redirect', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      fetched.push(String(input));
      expect(init?.redirect).toBe('error');
      return new Response(new Uint8Array(png));
    });
    const logo = 'https://pictures.example/logo.png';
    seed({ logo_url: logo });
    expect((await get(pictureUrl('brand-a', 'logo', { url: logo }, 400))).status).toBe(200);

    // A host that is not listed is shown as it is, never fetched by this server.
    const other = 'https://elsewhere.example/logo.png';
    expect(pictureUrl('brand-a', 'logo', { url: other }, 400)).toBe(other);
    seed({ logo_url: other });
    const { PICTURE_PATH, pictureQuery, pictureVersion } = await import('@/lib/link-in-bio/pictures');
    const forged = `${PICTURE_PATH}?${pictureQuery('brand-a', 'logo', 400, pictureVersion('brand-a', 'logo', { url: other }))}`;
    expect((await get(forged)).status).toBe(502);
    expect(fetched).toEqual([logo]);
    fetchSpy.mockRestore();
  });
});
