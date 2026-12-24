import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTwoBrandDb, type Row } from '../helpers/two-brand-db';
import { unwrapRefusal } from '@/lib/errors/owner-message';

/** Media belongs to the brand: no action reads, stores or changes another brand's. */

const state = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('../helpers/two-brand-db').createTwoBrandDb>,
}));

const BRAND_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BRAND_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ASSET_A = '11111111-1111-4111-8111-111111111111';
const ASSET_B = '22222222-2222-4222-8222-222222222222';
const NEW_ASSET = '33333333-3333-4333-8333-333333333333';

const context = () => ({
  supabase: state.db.client,
  accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  user: { id: 'user-a' },
  features: { paidAds: true, tournaments: true, pinterest: false },
});

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context() }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => context() }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => state.db.client,
  tryCreateServiceSupabaseClient: () => state.db.client,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const asset = (id: string, brand: string, over: Row = {}): Row => ({
  id,
  account_id: brand,
  storage_path: `${brand}/${id}/photo.jpg`,
  file_name: 'photo.jpg',
  media_type: 'image',
  mime_type: 'image/jpeg',
  size_bytes: 10,
  tags: [],
  processed_status: 'ready',
  derived_variants: {},
  aspect_class: 'square',
  ...over,
});

const pathOf = (id: string, brand: string) => `${brand}/${id}/photo.jpg`;

function seed(extra: Record<string, Row[]> = {}) {
  state.db = createTwoBrandDb({
    media_assets: [asset(ASSET_A, BRAND_A), asset(ASSET_B, BRAND_B)],
    media_library: [],
    ...extra,
  });
  return state.db;
}

const byId = (table: string, id: string) => state.db.rows(table).find((row) => row.id === id);

beforeEach(() => {
  seed();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('finalising an upload', () => {
  const finalise = async (over: Record<string, unknown> = {}) => {
    const { finaliseMediaUpload } = await import('@/app/(app)/library/actions');
    return finaliseMediaUpload({
      assetId: NEW_ASSET,
      fileName: 'menu.jpg',
      mimeType: 'image/jpeg',
      size: 10,
      storagePath: `${BRAND_A}/${NEW_ASSET}/menu.jpg`,
      derivedVariants: { story: `derived/${NEW_ASSET}/story.jpg` },
      ...over,
    });
  };

  it('saves a new upload under the brand in both tables', async () => {
    await finalise();

    expect(byId('media_assets', NEW_ASSET)).toMatchObject({ account_id: BRAND_A, processed_status: 'ready' });
    expect(byId('media_library', NEW_ASSET)).toMatchObject({ account_id: BRAND_A });
  });

  it('builds the derived paths itself and ignores unknown sizes', async () => {
    await finalise({ derivedVariants: { story: `derived/${ASSET_B}/story.jpg`, banner: `derived/${ASSET_B}/x.jpg` } });

    expect(byId('media_assets', NEW_ASSET)?.derived_variants).toEqual({
      original: `${BRAND_A}/${NEW_ASSET}/menu.jpg`,
      story: `derived/${NEW_ASSET}/story.jpg`,
    });
  });

  it("refuses an asset id held by another brand", async () => {
    await expect(finalise({ assetId: ASSET_B, storagePath: `${BRAND_A}/${ASSET_B}/menu.jpg` })).resolves.toEqual({ error: expect.stringContaining('could not be saved') });

    expect(byId('media_assets', ASSET_B)).toMatchObject({ account_id: BRAND_B, storage_path: pathOf(ASSET_B, BRAND_B) });
    expect(state.db.rows('media_library')).toHaveLength(0);
  });

  it('refuses an id held by another brand in the media library, writing neither table', async () => {
    seed({ media_library: [{ id: NEW_ASSET, account_id: BRAND_B, file_url: 'kept' }] });

    await expect(finalise()).resolves.toEqual({ error: expect.stringContaining('could not be saved') });

    expect(byId('media_library', NEW_ASSET)).toMatchObject({ account_id: BRAND_B, file_url: 'kept' });
    expect(byId('media_assets', NEW_ASSET)).toBeUndefined();
  });

  it('keeps a row with its brand when the same id is inserted concurrently', async () => {
    state.db.hooks.beforeInsert = (table) => {
      if (table !== 'media_assets') return;
      state.db.hooks.beforeInsert = undefined;
      state.db.rows('media_assets').push(asset(NEW_ASSET, BRAND_B));
    };

    await expect(finalise()).resolves.toEqual({ error: expect.stringContaining('could not be saved') });

    expect(byId('media_assets', NEW_ASSET)).toMatchObject({ account_id: BRAND_B, storage_path: pathOf(NEW_ASSET, BRAND_B) });
  });

  it("updates the brand's own row when the same upload is finalised again", async () => {
    await finalise();
    await finalise({ fileName: 'renamed.jpg' });

    expect(state.db.rows('media_assets').filter((row) => row.id === NEW_ASSET)).toHaveLength(1);
    expect(byId('media_assets', NEW_ASSET)).toMatchObject({ file_name: 'renamed.jpg' });
  });

  it('writes nothing when the ownership check fails', async () => {
    state.db.hooks.readError = 'media_assets';

    await expect(finalise()).rejects.toBeTruthy();

    expect(byId('media_assets', NEW_ASSET)).toBeUndefined();
  });

  it.each([
    ['another brand folder', `${BRAND_B}/${NEW_ASSET}/menu.jpg`],
    ['another asset folder', `${BRAND_A}/${ASSET_B}/menu.jpg`],
    ['a parent step', `${BRAND_A}/${NEW_ASSET}/../${ASSET_B}/menu.jpg`],
    ['a nested folder', `${BRAND_A}/${NEW_ASSET}/inner/menu.jpg`],
    ['no file name', `${BRAND_A}/${NEW_ASSET}/`],
  ])('refuses a storage path with %s', async (_name, storagePath) => {
    await expect(finalise({ storagePath })).resolves.toEqual({ error: expect.stringContaining('could not be saved') });

    expect(byId('media_assets', NEW_ASSET)).toBeUndefined();
  });

  it('refuses an asset id that is not a uuid', async () => {
    await expect(finalise({ assetId: 'menu', storagePath: `${BRAND_A}/menu/menu.jpg` })).resolves.toEqual({ error: expect.stringContaining('could not be saved') });
  });

  it('issues an upload path that finalising accepts, even for a name with repeated dots', async () => {
    const { requestMediaUpload } = await import('@/app/(app)/library/actions');
    Object.assign(state.db.client.storage, {
      from: () => ({ createSignedUploadUrl: async () => ({ data: { signedUrl: 'https://upload.test' }, error: null }) }),
    });

    const issued = unwrapRefusal(await requestMediaUpload({ fileName: 'Sunday...menu.jpg', mimeType: 'image/jpeg', size: 10 }));

    expect(issued.storagePath).not.toContain('..');
  });
});

describe('replacing media everywhere', () => {
  it("keeps media library rows with their own brand", async () => {
    seed({
      media_assets: [asset(ASSET_A, BRAND_A), asset(NEW_ASSET, BRAND_A)],
      media_library: [{ id: NEW_ASSET, account_id: BRAND_B, file_url: 'kept' }],
    });
    const { replaceMediaAssetEverywhere } = await import('@/app/(app)/library/actions');

    await expect(replaceMediaAssetEverywhere({ oldAssetId: ASSET_A, newAssetId: NEW_ASSET })).resolves.toEqual({ error: expect.stringContaining('not found for this account') });

    expect(byId('media_library', NEW_ASSET)).toMatchObject({ account_id: BRAND_B, file_url: 'kept' });
  });
});

describe('publish media URLs', () => {
  it("signs only the publishing brand's media", async () => {
    const { resolveMediaUrls } = await import('@/lib/publishing/resolve-media-urls');

    const result = await resolveMediaUrls({ accountId: BRAND_A, mediaIds: [ASSET_A, ASSET_B] });

    expect(result).toEqual({ signedUrls: [`https://storage.test/${pathOf(ASSET_A, BRAND_A)}`], failedCount: 1 });
    expect(state.db.signed).not.toContain(pathOf(ASSET_B, BRAND_B));
  });
});

describe('planner previews', () => {
  const content = (mediaIds: string[]): Row => ({
    id: 'content-1',
    account_id: BRAND_A,
    platform: 'instagram',
    placement: 'feed',
    status: 'scheduled',
    scheduled_for: '2026-10-15T11:00:00Z',
    deleted_at: null,
    auto_generated: false,
    prompt_context: null,
    campaigns: null,
    content_variants: [{ body: 'Hello', media_ids: mediaIds }],
    publish_jobs: [],
  });

  it("does not show another brand's media on a post", async () => {
    seed({ content_items: [content([ASSET_A, ASSET_B])] });
    const { getPlannerContentDetail } = await import('@/lib/planner/data');

    const detail = await getPlannerContentDetail('content-1');

    expect(detail?.media.map((item) => item.id)).toEqual([ASSET_A]);
    expect(state.db.signed).not.toContain(pathOf(ASSET_B, BRAND_B));
  });

  it("does not show another brand's media in the calendar", async () => {
    seed({ content_items: [content([ASSET_B])] });
    const { getPlannerOverview } = await import('@/lib/planner/data');

    const overview = await getPlannerOverview({ includeActivity: false });

    expect(overview.items).toHaveLength(1);
    expect(overview.items[0]?.mediaPreview ?? null).toBeNull();
    expect(state.db.signed).not.toContain(pathOf(ASSET_B, BRAND_B));
  });
});

describe('tournament media', () => {
  const tournament: Row = {
    id: 'tournament-1',
    account_id: BRAND_A,
    sport: 'football',
    status: 'active',
    platforms: ['instagram'],
    base_image_square_id: ASSET_B,
    base_image_story_id: null,
    post_lead_hours: 24,
  };
  const post: Row = {
    id: 'content-1',
    account_id: BRAND_A,
    platform: 'instagram',
    placement: 'feed',
    status: 'draft',
    deleted_at: null,
    prompt_context: { source: 'tournament', tournament_fixture_id: 'fixture-1' },
  };
  const seedPost = () =>
    seed({
      tournaments: [tournament],
      content_items: [post],
      content_variants: [{ id: 'variant-1', content_item_id: 'content-1', media_ids: [ASSET_A, ASSET_B] }],
      publish_jobs: [],
      tournament_fixtures: [{ id: 'fixture-1', content_generated: false }],
    });

  it("does not sign another brand's media in a fixture preview", async () => {
    seedPost();
    const { getFixturePreview } = await import('@/app/actions/tournament');

    const preview = await getFixturePreview('tournament-1', 'fixture-1');

    expect(preview.success).toBe(true);
    expect(state.db.signed).toContain(pathOf(ASSET_A, BRAND_A));
    expect(state.db.signed).not.toContain(pathOf(ASSET_B, BRAND_B));
  });

  it("does not delete another brand's media or file with a fixture's posts", async () => {
    seedPost();
    // Generated pictures live under the tournament's folder; only those are removed.
    const generated = 'tournaments/tournament-1/fixture-1/instagram-feed.jpg';
    byId('media_assets', ASSET_A)!.storage_path = generated;
    byId('media_assets', ASSET_B)!.storage_path = generated.replace('feed', 'story');
    state.db.rows('content_items')[0]!.prompt_context = { source: 'tournament', tournament_fixture_id: 'fixture-1', tournament_id: 'tournament-1' };
    const { deleteFixtureContentItems } = await import('@/lib/tournament/generate');

    await deleteFixtureContentItems(state.db.client as never, 'fixture-1', BRAND_A);

    expect(byId('media_assets', ASSET_A)).toBeUndefined();
    expect(byId('media_assets', ASSET_B)).toBeDefined();
    expect(state.db.removed).toEqual([generated]);
  });

  it("does not use another brand's media as a base image", async () => {
    seed({
      tournaments: [{ ...tournament, sport: 'football', status: 'active', platforms: ['instagram'], post_template: 'x' }],
      tournament_fixtures: [{ id: 'fixture-1', tournament_id: 'tournament-1', content_generated: false, showing: true, teams_confirmed: true, team_a: 'A', team_b: 'B', round: 'group_stage', kick_off_at: '2027-06-17T19:00:00Z' }],
      content_items: [],
      link_in_bio_profiles: [{ account_id: BRAND_A, display_name: 'Venue', booking_url: 'https://venue.example/book' }],
      accounts: [{ id: BRAND_A, display_name: 'Venue' }],
    });
    const { generateFixtureContent } = await import('@/lib/tournament/generate');

    await expect(
      generateFixtureContent(
        {
          id: 'tournament-1',
          accountId: BRAND_A,
          sport: 'football',
          platforms: ['instagram'],
          baseImageSquareId: ASSET_B,
          baseImageStoryId: null,
        } as never,
        {
          id: 'fixture-1',
          matchNumber: 1,
          teamA: 'England',
          teamB: 'Wales',
          kickOffAt: '2026-06-14T14:00:00Z',
          round: 'group',
          groupName: 'A',
        } as never,
      ),
    ).rejects.toThrow('Base image asset not found');

    expect(state.db.downloaded).toEqual([]);
  });
});
