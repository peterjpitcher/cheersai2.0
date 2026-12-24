// Each optional part of the public page can fail without taking the buttons with it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ASSET_A, BRAND_A, TILE_A, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;
const management = vi.hoisted(() => ({ listManagementEvents: vi.fn(), getManagementEventDetail: vi.fn() }));

vi.mock('next/cache', () => ({ unstable_cache: (load: () => unknown) => load, revalidateTag: vi.fn() }));
vi.mock('@/lib/management-app/client', () => management);
vi.mock('@/lib/supabase/service', () => ({ tryCreateServiceSupabaseClient: () => db.client }));

const { getLinkPageShell } = await import('@/lib/link-in-bio/public');
const { LinkInBioPublicPage } = await import('@/features/link-in-bio/public/link-in-bio-public-page');
const { LiveCampaigns, LiveEvents } = await import('@/features/link-in-bio/public/live-sections');

async function firstResponse(): Promise<string> {
  const shell = await getLinkPageShell(BRAND_A, 'brand-a');
  if (!shell) throw new Error('no page');
  return renderToStaticMarkup(createElement(LinkInBioPublicPage, {
    data: { ...shell, campaigns: [] },
    live: null,
  }));
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createLinkInBioDb({
    link_in_bio_profiles: [{
      account_id: BRAND_A, slug: 'brand-a', display_name: 'Brand A', theme: {}, template: 'classic', font_family: 'inter',
      is_published: true, hero_media_id: ASSET_A, booking_url: 'https://example.com/book', phone_number: '+441753682707',
      website_url: 'https://example.com',
    }],
    link_in_bio_tiles: [{ id: TILE_A, account_id: BRAND_A, enabled: true, title: 'Private hire', cta_label: 'See', cta_url: 'https://example.com/hire', media_asset_id: ASSET_A }],
    accounts: [{ id: BRAND_A, timezone: 'Europe/London', management_import_enabled: true }],
    management_app_connections: [{ account_id: BRAND_A, base_url: 'https://management.example', api_key: 'k', enabled: true }],
  });
});

describe('a failed lookup leaves the buttons', () => {
  it.each(['link_in_bio_tiles', 'media_assets', 'accounts'])('when %s cannot be read', async (table) => {
    db.fail(table);
    const html = await firstResponse();
    expect(html).toContain('Book a table');
    expect(html).toContain('tel:+441753682707');
    expect(html.includes('Private hire')).toBe(table !== 'link_in_bio_tiles');
    expect(html.includes('pic=hero')).toBe(table !== 'media_assets');
    expect(console.error).toHaveBeenCalled();
  });

  it('when campaigns cannot be read, their section is left out and somebody is told', async () => {
    db.fail('content_items');
    await expect(LiveCampaigns({ accountId: BRAND_A, slug: 'brand-a', timezone: 'Europe/London' })).resolves.toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it('when the events feed is down, visitors get a link to the website', async () => {
    management.listManagementEvents.mockRejectedValue(new Error('down'));
    const html = renderToStaticMarkup(await LiveEvents({ accountId: BRAND_A, slug: 'brand-a', timezone: 'Europe/London', websiteUrl: 'https://example.com' }));
    expect(html).toContain('See what&#x27;s on');
    expect(html).toContain('https://example.com/?utm_source=instagram');
    expect(console.error).toHaveBeenCalled();
  });
});
