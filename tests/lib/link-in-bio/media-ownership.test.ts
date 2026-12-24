import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ASSET_A, ASSET_B, BRAND_A, BRAND_B, TILE_A, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: vi.fn(async () => ({ supabase: db.client, accountId: BRAND_A })),
}));
vi.mock('@/lib/billing/entitlement-server', () => ({
  requireEntitledContext: vi.fn(async () => ({ supabase: db.client, accountId: BRAND_A })),
}));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => db.client,
  createServiceSupabaseClient: () => db.client,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));

const { createLinkInBioTile, updateLinkInBioTile, upsertLinkInBioProfile } = await import('@/lib/link-in-bio/profile');
const { setLinkInBioPublished, updateLinkInBioProfileSettings, upsertLinkInBioTileSettings } = await import('@/app/(app)/settings/actions');
const { getPublicLinkInBioPageData } = await import('@/lib/link-in-bio/public');
const { runAction } = await import('@/lib/actions/result');

type ProfileInput = Parameters<typeof upsertLinkInBioProfile>[0];
type TileInput = Parameters<typeof createLinkInBioTile>[0];

/** The saving rules live below the screens, so they are tested there, with the result an action gives. */
const save = (write: () => Promise<unknown>) =>
  runAction('test save', 'Could not save.', async () => {
    await write();
    return { success: true };
  });
const saveProfile = (input: ProfileInput) => save(() => upsertLinkInBioProfile(input));
const saveTile = (input: TileInput) => save(() => (input.id ? updateLinkInBioTile(input.id, input) : createLinkInBioTile(input)));

const OWN_LOGO = `${BRAND_A}/${ASSET_A}/a.jpg`;
const OTHER_LOGO = `${BRAND_B}/${ASSET_B}/b.jpg`;
const NOT_YOURS = 'That image is not in your library. Choose another one and save again.';
const BAD_LOGO = 'That logo cannot be used. Upload it again and save.';

function profileRow(overrides: Record<string, unknown> = {}) {
  return {
    account_id: BRAND_A,
    slug: 'brand-a',
    display_name: 'Brand A',
    theme: {},
    template: 'classic',
    font_family: 'inter',
    is_published: true,
    logo_url: OWN_LOGO,
    hero_media_id: null,
    website_url: null,
    ...overrides,
  };
}

function tileRow(mediaAssetId: string) {
  return {
    id: TILE_A,
    account_id: BRAND_A,
    title: 'Book',
    cta_label: 'Book',
    cta_url: 'https://example.com',
    media_asset_id: mediaAssetId,
    enabled: true,
    position: 0,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createLinkInBioDb({ link_in_bio_profiles: [profileRow()] });
});

describe('saving a page', () => {
  const tile = { title: 'Book', ctaLabel: 'Book', ctaUrl: 'https://example.com' };

  it("accepts the brand's own logo, hero and tile image, and no hero at all", async () => {
    await expect(saveProfile({ slug: 'brand-a', logoUrl: OWN_LOGO, heroMediaId: null })).resolves.toEqual({ success: true });
    await expect(saveProfile({ slug: 'brand-a', logoUrl: `media/${OWN_LOGO}`, heroMediaId: ASSET_A })).resolves.toEqual({ success: true });
    await expect(saveProfile({ slug: 'brand-a', logoUrl: 'https://example.com/logo.png' })).resolves.toEqual({ success: true });
    await expect(saveTile({ ...tile, mediaAssetId: ASSET_A })).resolves.toEqual({ success: true });
    await expect(saveTile({ ...tile, id: TILE_A, mediaAssetId: ASSET_A })).resolves.toEqual({ success: true });
    expect(db.writes).toHaveLength(5);
  });

  it("refuses another brand's hero or tile image and writes nothing", async () => {
    await expect(saveProfile({ slug: 'brand-a', heroMediaId: ASSET_B })).resolves.toEqual({ success: false, error: NOT_YOURS });
    await expect(saveTile({ ...tile, mediaAssetId: ASSET_B })).resolves.toEqual({ success: false, error: NOT_YOURS });
    await expect(saveTile({ ...tile, id: TILE_A, mediaAssetId: ASSET_B })).resolves.toEqual({ success: false, error: NOT_YOURS });
    expect(db.writes).toEqual([]);
  });

  it.each([OTHER_LOGO, `${BRAND_A}/../${OTHER_LOGO}`, `derived/${ASSET_B}/square.jpg`, 'http://example.com/logo.png'])(
    'refuses the logo %s',
    async (logoUrl) => {
      await expect(saveProfile({ slug: 'brand-a', logoUrl })).resolves.toEqual({ success: false, error: BAD_LOGO });
      expect(db.writes).toEqual([]);
    },
  );

  it('refuses when ownership cannot be checked', async () => {
    db.fail('media_assets');
    const result = await saveProfile({ slug: 'brand-a', heroMediaId: ASSET_A });
    expect(result.error).toContain('could not check that image');
    expect(db.writes).toEqual([]);
  });

  it('refuses values the schemas do not allow, naming the field', async () => {
    await expect(saveProfile({ slug: 'brand-a', bookingUrl: 'not a link' })).resolves.toEqual({
      success: false,
      error: 'Check the booking link and try again.',
    });
    await expect(saveTile({ ...tile, ctaUrl: 'not a link' })).resolves.toEqual({ success: false, error: 'Check the tile link and try again.' });
    expect(db.writes).toEqual([]);
  });

  it('publishes and unpublishes the saved address, including a long one', async () => {
    db = createLinkInBioDb({ link_in_bio_profiles: [profileRow({ slug: 'a'.repeat(64), is_published: false })] });
    await expect(setLinkInBioPublished(true)).resolves.toEqual({ success: true });
    await expect(setLinkInBioPublished(false)).resolves.toEqual({ success: true });
    expect(db.writes.map(({ row }) => [row.slug, row.is_published])).toEqual([
      ['a'.repeat(64), true],
      ['a'.repeat(64), false],
    ]);
  });

  it('does not publish when no page is saved or the page cannot be read', async () => {
    db = createLinkInBioDb();
    await expect(setLinkInBioPublished(true)).resolves.toEqual({ success: false, error: 'Save your page details first.' });
    db = createLinkInBioDb({ link_in_bio_profiles: [profileRow()] });
    db.fail('link_in_bio_profiles');
    await expect(setLinkInBioPublished(true)).resolves.toEqual({ success: false, error: 'Could not publish your page. Please try again.' });
    expect(db.writes).toEqual([]);
  });

  it('says when the address is already another page', async () => {
    const from = db.client.from;
    db.client.from = (table: string) => {
      const builder = from(table);
      if (table === 'link_in_bio_profiles') {
        builder.upsert = () => {
          builder.single = async () => ({ data: null, error: { code: '23505', message: 'duplicate key' } });
          return builder;
        };
      }
      return builder;
    };
    await expect(updateLinkInBioProfileSettings({ slug: 'taken', theme: {} })).resolves.toEqual({
      success: false,
      error: 'That page address is already taken. Choose a different one.',
    });
  });

  it('saves the layout and lettering, and leaves them alone when not sent', async () => {
    await updateLinkInBioProfileSettings({ slug: 'brand-a', theme: {}, template: 'minimal', fontFamily: 'playfair' });
    await updateLinkInBioProfileSettings({ slug: 'brand-a', theme: {} });
    expect(db.writes[0]?.row).toMatchObject({ template: 'minimal', font_family: 'playfair' });
    expect(db.writes[1]?.row).not.toHaveProperty('template');
    expect(db.writes[1]?.row).not.toHaveProperty('font_family');
  });

  it('applies the same rules on the Settings path', async () => {
    const form = { slug: 'brand-a', theme: {} };
    await expect(updateLinkInBioProfileSettings({ ...form, logoUrl: OTHER_LOGO })).resolves.toEqual({ success: false, error: BAD_LOGO });
    await expect(updateLinkInBioProfileSettings({ ...form, heroMediaId: ASSET_B })).resolves.toEqual({ success: false, error: NOT_YOURS });
    await expect(upsertLinkInBioTileSettings({ ...tile, mediaAssetId: ASSET_B })).resolves.toEqual({ success: false, error: NOT_YOURS });
    await expect(upsertLinkInBioTileSettings({ ...tile, id: TILE_A, mediaAssetId: ASSET_B })).resolves.toEqual({ success: false, error: NOT_YOURS });
    expect(db.writes).toEqual([]);

    await expect(updateLinkInBioProfileSettings({ ...form, logoUrl: OWN_LOGO })).resolves.toEqual({ success: true });
    expect(db.writes).toHaveLength(1);
  });
});

describe('showing a public page', () => {
  it("shows the brand's own media at resized addresses, signing nothing", async () => {
    db = createLinkInBioDb({
      link_in_bio_profiles: [profileRow({ hero_media_id: ASSET_A })],
      link_in_bio_tiles: [tileRow(ASSET_A)],
    });

    const data = await getPublicLinkInBioPageData('brand-a');

    expect(data?.logoMedia?.url).toContain('pic=logo&w=400');
    expect(data?.heroMedia?.url).toContain('pic=hero&w=720');
    expect(data?.tiles[0]?.media?.url).toContain(`pic=tile-${TILE_A}&w=200`);
    expect(db.signed).toEqual([]);
  });

  it("never shows another brand's media, however it was stored", async () => {
    db = createLinkInBioDb({
      link_in_bio_profiles: [profileRow({ logo_url: OTHER_LOGO, hero_media_id: ASSET_B })],
      link_in_bio_tiles: [tileRow(ASSET_B)],
    });

    const data = await getPublicLinkInBioPageData('brand-a');

    expect(db.signed).toEqual([]);
    expect(data?.logoMedia).toBeNull();
    expect(data?.heroMedia).toBeNull();
    expect(data?.tiles[0]?.media).toBeNull();
  });
});
