import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ASSET_A, BRAND_A, TILE_A, createLinkInBioDb } from '../../helpers/link-in-bio-db';

let db: ReturnType<typeof createLinkInBioDb>;
const revalidateTag = vi.fn();

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ supabase: db.client, accountId: BRAND_A }) }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => ({ supabase: db.client, accountId: BRAND_A }) }));
vi.mock('@/lib/supabase/service', () => ({
  tryCreateServiceSupabaseClient: () => db.client,
  createServiceSupabaseClient: () => db.client,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag, unstable_cache: (load: () => unknown) => load }));
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }));

const profile = await import('@/lib/link-in-bio/profile');
const settings = await import('@/app/(app)/settings/actions');

const tile = { title: 'Book', ctaLabel: 'Book', ctaUrl: 'https://example.com' };

beforeEach(() => {
  revalidateTag.mockReset();
  db = createLinkInBioDb({
    link_in_bio_profiles: [{ account_id: BRAND_A, slug: 'brand-a', theme: {} }],
    // A delete on the in-memory database is not needed: only the expiry is checked.
    link_in_bio_tiles: [{ id: TILE_A, account_id: BRAND_A, position: 0 }],
  });
  const from = db.client.from;
  db.client.from = (table: string) => {
    const builder = from(table) as ReturnType<typeof from> & { delete?: () => unknown };
    builder.delete = () => builder;
    return builder;
  };
});

describe('saved parts of the public page are expired by every save', () => {
  it.each([
    ['save profile', () => profile.upsertLinkInBioProfile({ slug: 'brand-a', heroMediaId: ASSET_A })],
    ['add tile', () => profile.createLinkInBioTile(tile)],
    ['change tile', () => profile.updateLinkInBioTile(TILE_A, tile)],
    ['delete tile', () => profile.deleteLinkInBioTile(TILE_A)],
    ['reorder', () => profile.reorderLinkInBioTiles({ tileIdsInOrder: [TILE_A] })],
    ['settings: publish', () => settings.setLinkInBioPublished(true)],
    ['settings: unpublish', () => settings.setLinkInBioPublished(false)],
    ['settings: save profile', () => settings.updateLinkInBioProfileSettings({ slug: 'brand-a', theme: {} })],
    ['settings: add tile', () => settings.upsertLinkInBioTileSettings(tile)],
    ['settings: change tile', () => settings.upsertLinkInBioTileSettings({ ...tile, id: TILE_A })],
    ['settings: remove tile', () => settings.removeLinkInBioTile(TILE_A)],
    ['settings: reorder', () => settings.reorderLinkInBioTilesSettings({ tileIds: [TILE_A] })],
  ])('%s', async (_path, save) => {
    await save();
    expect(revalidateTag).toHaveBeenCalledWith(`link-page:${BRAND_A}`, { expire: 0 });
  });

  it('saves a number in the international form', async () => {
    await profile.upsertLinkInBioProfile({ slug: 'brand-a', phoneNumber: '01753 682707', whatsappNumber: '07700 900123' });
    expect(db.writes[0]?.row).toMatchObject({ phone_number: '+441753682707', whatsapp_number: '+447700900123' });
  });

  it('keeps the chosen main button when saving from Settings', async () => {
    await settings.updateLinkInBioProfileSettings({ slug: 'brand-a', theme: { primaryAction: 'menu' } });
    expect(db.writes[0]?.row).toMatchObject({ theme: { primaryAction: 'menu' } });
  });

  it.each(['7700 900123', '12345', '+44 0 1753'])('refuses the number %s with a message for the owner', async (number) => {
    for (const field of ['phoneNumber', 'whatsappNumber'] as const) {
      await expect(profile.upsertLinkInBioProfile({ slug: 'brand-a', [field]: number })).rejects.toThrow(/start a UK number with 0/i);
    }
    expect(db.writes).toEqual([]);
  });

  it('shows the same message under the field in Settings', async () => {
    const { linkInBioProfileFormSchema } = await import('@/features/settings/schema');
    const result = linkInBioProfileFormSchema.safeParse({ slug: 'brand-a', theme: {}, whatsappNumber: '7700 900123' });
    expect(result.error?.issues[0]?.path).toEqual(['whatsappNumber']);
    expect(result.error?.issues[0]?.message).toMatch(/start a UK number with 0/i);
    expect(linkInBioProfileFormSchema.safeParse({ slug: 'brand-a', theme: {}, phoneNumber: '', whatsappNumber: '+33 1 23 45 67 89' }).success).toBe(true);
  });
});
