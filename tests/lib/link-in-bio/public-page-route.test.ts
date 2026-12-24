import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BRAND_A, BRAND_B, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;
const notFound = vi.fn(() => {
  throw new Error('NOT_FOUND');
});

vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => db.client,
  createServiceSupabaseClient: () => db.client,
}));
vi.mock('next/navigation', () => ({ notFound: () => notFound() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('next/cache', () => ({ unstable_cache: (load: () => unknown) => load, revalidateTag: vi.fn() }));
vi.mock('@/features/link-in-bio/public', () => ({
  LinkInBioPublicPage: () => null,
  LiveCampaigns: () => null,
  LiveEvents: () => null,
  TapCounter: () => null,
}));

const { default: LinkInBioPage, generateMetadata } = await import('@/app/(public)/l/[slug]/page');

const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

beforeEach(() => {
  const row = { theme: {}, template: 'classic', font_family: 'inter', logo_url: null, hero_media_id: null };
  db = createLinkInBioDb({
    link_in_bio_profiles: [
      { ...row, account_id: BRAND_A, slug: 'brand-a', display_name: 'Brand A', bio: 'Open daily', is_published: true },
      { ...row, account_id: BRAND_B, slug: 'brand-b', display_name: 'Brand B', bio: 'Coming soon', is_published: false },
    ],
  });
});

describe('public link page', () => {
  it('shows a published page with its name and bio', async () => {
    await expect(generateMetadata(params('brand-a'))).resolves.toMatchObject({
      title: { absolute: 'Brand A' },
      description: 'Open daily',
    });
    await expect(LinkInBioPage(params('brand-a'))).resolves.toBeTruthy();
  });

  it.each(['brand-b', 'nobody-here'])('gives 404 for %s without loading or naming anything', async (slug) => {
    await expect(generateMetadata(params(slug))).resolves.toEqual({ title: 'Link in bio' });
    await expect(LinkInBioPage(params(slug))).rejects.toThrow('NOT_FOUND');
    expect(db.reads).toEqual(['link_in_bio_profiles', 'link_in_bio_profiles']);
  });

  it("sends a shared link the venue's name, description and picture", async () => {
    db.tables.link_in_bio_profiles![0]!.logo_url = `${BRAND_A}/logo.png`;
    const metadata = await generateMetadata(params('brand-a'));
    const picture = expect.stringMatching(/^https?:\/\/.+\/api\/link-page\/image\?page=brand-a&pic=logo&w=1200&v=/);
    expect(metadata).toMatchObject({
      openGraph: { title: 'Brand A', description: 'Open daily', images: [picture] },
      twitter: { card: 'summary', title: 'Brand A' },
    });
  });

  it('stops showing the page of a closed brand, without naming it', async () => {
    db.tables.accounts = [{ id: BRAND_A, archived_at: '2026-12-01T00:00:00Z' }];
    await expect(generateMetadata(params('brand-a'))).resolves.toEqual({ title: 'Link in bio' });
    await expect(LinkInBioPage(params('brand-a'))).rejects.toThrow('NOT_FOUND');
    expect(db.reads).not.toContain('link_in_bio_tiles');
  });

  it('refuses rather than shows the page when the brand cannot be checked', async () => {
    db.fail('accounts');
    await expect(LinkInBioPage(params('brand-a'))).rejects.toBeTruthy();
  });
});
