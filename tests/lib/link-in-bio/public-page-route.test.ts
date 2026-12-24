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
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/features/link-in-bio/public', () => ({ LinkInBioPublicPage: () => null }));
vi.mock('@/lib/link-in-bio/tracking', () => ({ recordPageView: vi.fn() }));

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
      title: 'Brand A | Cheers',
      description: 'Open daily',
    });
    await expect(LinkInBioPage(params('brand-a'))).resolves.toBeTruthy();
  });

  it.each(['brand-b', 'nobody-here'])('gives 404 for %s without loading or naming anything', async (slug) => {
    await expect(generateMetadata(params(slug))).resolves.toEqual({ title: 'Link in bio' });
    await expect(LinkInBioPage(params(slug))).rejects.toThrow('NOT_FOUND');
    expect(db.reads).toEqual(['link_in_bio_profiles', 'link_in_bio_profiles']);
  });
});
