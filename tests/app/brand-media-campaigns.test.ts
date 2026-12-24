import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTwoBrandDb, type Row } from '../helpers/two-brand-db';

/** Media belongs to the brand: a campaign neither stores nor sends another brand's image. */

const state = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('../helpers/two-brand-db').createTwoBrandDb>,
  generatedAssetId: '' as string,
}));

const BRAND_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BRAND_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ASSET_A = '11111111-1111-4111-8111-111111111111';
const ASSET_B = '22222222-2222-4222-8222-222222222222';

const context = () => ({
  accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  user: { id: 'user-a' },
  role: 'owner',
  features: { paidAds: true },
});

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context() }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => state.db.client }));
vi.mock('@/lib/billing/entitlement-server', () => ({ assertEntitled: vi.fn(), EntitlementError: class extends Error {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/publishing/audit', () => ({ logPublishAuditEvent: vi.fn() }));
vi.mock('@/lib/meta/ad-account-tokens', () => ({
  getMetaAdAccountTokens: async () => ({ accessToken: 'token', conversionsApiToken: null }),
}));
vi.mock('@/lib/meta/marketing', () => ({
  createMetaCampaign: vi.fn(async () => ({ id: 'meta-campaign' })),
  createMetaAdSet: vi.fn(async () => ({ id: 'meta-adset' })),
  uploadMetaImage: vi.fn(async () => ({ hash: 'hash' })),
  createMetaAdCreative: vi.fn(async () => ({ id: 'creative' })),
  createMetaAd: vi.fn(async () => ({ id: 'meta-ad' })),
  pauseMetaObject: vi.fn(),
  setMetaObjectStatus: vi.fn(),
  searchMetaGeoLocations: vi.fn(async () => []),
  searchMetaInterests: vi.fn(async () => []),
  fetchMetaObjectInsights: vi.fn(),
  MetaApiError: class MetaApiError extends Error {},
}));
vi.mock('@/lib/management-app/data', () => ({
  getManagementConnectionConfig: async () => ({ baseUrl: 'https://management.example.com', apiKey: 'k', enabled: true }),
}));
vi.mock('@/lib/management-app/client', () => ({
  createManagementMetaAdsLink: vi.fn(async (_config: unknown, input: { destinationUrl: string; variants?: Array<{ utmContent: string }> }) => ({
    shortUrl: 'https://l.the-anchor.pub/ma1',
    shortCode: 'ma1',
    destinationUrl: input.destinationUrl,
    utmDestinationUrl: input.destinationUrl,
    variants: (input.variants ?? []).map((variant) => ({
      shortUrl: 'https://l.the-anchor.pub/mv1',
      shortCode: 'mv1',
      destinationUrl: input.destinationUrl,
      utmDestinationUrl: input.destinationUrl,
      utmContent: variant.utmContent,
    })),
  })),
  ManagementApiError: class ManagementApiError extends Error {},
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { ...actual, featureFlags: { ...actual.featureFlags, foodBooking: true, foodOptimisation: false } };
});

const adFor = (mediaAssetId: string | null) => ({
  name: 'Ad 1',
  headline: 'Book a table',
  primary_text: 'Book a table for Sunday lunch with us.',
  description: 'Reserve now',
  cta: 'BOOK_NOW' as const,
  creative_brief: 'Lunch photo',
  angle: 'Booking',
  media_asset_id: mediaAssetId,
});

const adSetFor = (ads: unknown[], over: Record<string, unknown> = {}) => ({
  name: 'Evergreen',
  phase_label: 'Evergreen',
  phase_start: '2026-06-09',
  phase_end: '2026-06-20',
  audience_description: 'Local adults',
  targeting: { age_min: 18, age_max: 65, geo_locations: { countries: ['GB'] } },
  placements: 'AUTO',
  optimisation_goal: 'LINK_CLICKS',
  bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
  ads,
  ...over,
});

vi.mock('@/lib/campaigns/generate', () => ({
  generateCampaign: vi.fn(async (input: { phases: Array<{ phaseLabel: string; phaseStart: string; phaseEnd: string | null }> }) => ({
    objective: 'OUTCOME_SALES',
    rationale: 'Roast.',
    campaign_name: 'Roast',
    special_ad_category: 'NONE',
    ad_sets: input.phases.map((phase) => ({
      name: phase.phaseLabel,
      phase_label: phase.phaseLabel,
      phase_start: phase.phaseStart,
      phase_end: phase.phaseEnd,
      audience_description: 'Local diners',
      targeting: { age_min: 18, age_max: 65, geo_locations: { countries: ['GB'] } },
      placements: 'AUTO',
      optimisation_goal: 'OFFSITE_CONVERSIONS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      ads: [
        {
          name: 'Ad 1',
          headline: 'Roast table',
          primary_text: 'Book a table for our Sunday roast, served from 1pm.',
          description: 'Reserve now',
          cta: 'BOOK_NOW',
          creative_brief: 'Roast',
          angle: 'Booking',
          media_asset_id: state.generatedAssetId,
        },
      ],
    })),
  })),
}));

const asset = (id: string, brand: string): Row => ({ id, account_id: brand, storage_path: `${brand}/${id}/photo.jpg` });
const pathOf = (id: string, brand: string) => `${brand}/${id}/photo.jpg`;

const adAccount: Row = {
  account_id: BRAND_A,
  setup_complete: true,
  meta_account_id: 'act_123',
  meta_pixel_id: '123456789012345',
  conversion_event_name: 'Purchase',
  conversion_optimisation_enabled: true,
  timezone: 'Europe/London',
};

function seed(extra: Record<string, Row[]> = {}) {
  state.db = createTwoBrandDb({
    media_assets: [asset(ASSET_A, BRAND_A), asset(ASSET_B, BRAND_B)],
    meta_ad_accounts: [adAccount],
    accounts: [{ id: BRAND_A, display_name: 'The Crown' }],
    social_connections: [{ account_id: BRAND_A, provider: 'facebook', metadata: { pageId: 'page' } }],
    ...extra,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seed();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('saving a campaign draft', () => {
  const save = async (adSet: unknown) => {
    const { saveCampaignDraft } = await import('@/app/(app)/campaigns/actions');
    return saveCampaignDraft(
      {
        objective: 'OUTCOME_AWARENESS',
        rationale: 'r',
        campaign_name: 'Lunch',
        special_ad_category: 'NONE',
        ad_sets: [adSet],
      } as never,
      {
        budgetAmount: 50,
        budgetType: 'DAILY',
        geoRadiusMiles: 3,
        audienceMode: 'local_only',
        startDate: '2026-06-09',
        endDate: '2026-06-20',
        adsStopTime: '22:00',
        problemBrief: 'Lunch',
        campaignKind: 'evergreen',
        promotionName: 'Lunch',
        destinationUrl: 'https://vip-club.uk/ma123',
      } as never,
    );
  };

  it("stores the brand's own images", async () => {
    const result = await save(adSetFor([adFor(ASSET_A)], { adset_media_asset_id: ASSET_A }));

    expect(result).toHaveProperty('campaignId');
    expect(state.db.rows('ads')[0]?.media_asset_id).toBe(ASSET_A);
  });

  it.each([
    ['an ad image', adSetFor([adFor(ASSET_B)])],
    ['an ad set image', adSetFor([adFor(null)], { adset_media_asset_id: ASSET_B })],
  ])("refuses another brand's id as %s and writes nothing", async (_name, adSet) => {
    const result = await save(adSet);

    expect(result).toEqual({ error: expect.stringContaining('not in your media library') });
    expect(state.db.rows('meta_campaigns')).toHaveLength(0);
    expect(state.db.rows('ad_sets')).toHaveLength(0);
  });

  it('writes nothing when the check itself fails', async () => {
    state.db.hooks.readError = 'media_assets';

    const result = await save(adSetFor([adFor(ASSET_A)]));

    expect(result).toEqual({ error: expect.stringContaining('could not check') });
    expect(state.db.rows('meta_campaigns')).toHaveLength(0);
  });
});

describe('creating a food booking campaign', () => {
  const create = async () => {
    const { createFoodBookingCampaign } = await import('@/app/(app)/campaigns/actions');
    return createFoodBookingCampaign({
      promotionName: 'Roast',
      problemBrief: 'Fill Sunday.',
      brief: {
        services: [
          { serviceKey: 'sunday_roast', enabled: true, days: ['sunday'], startLocal: '13:00', endLocal: '18:00', lastOrdersLocal: '17:30' },
        ],
        bookingUrl: 'https://www.the-anchor.pub/book',
        serviceBookingUrls: {},
        foodHooks: [],
        weeks: 1,
        dayWeighting: 'even',
      },
      budgetAmount: 200,
      budgetType: 'LIFETIME',
      geoRadiusMiles: 3,
      audienceMode: 'local_only',
      startDate: '2026-06-09',
    } as never);
  };

  it("stores the brand's own image", async () => {
    state.generatedAssetId = ASSET_A;

    expect(await create()).toHaveProperty('campaignId');
  });

  it("refuses another brand's image and writes nothing", async () => {
    state.generatedAssetId = ASSET_B;

    expect(await create()).toEqual({ error: expect.stringContaining('not in your media library') });
    expect(state.db.rows('meta_campaigns')).toHaveLength(0);
  });
});

describe('publishing a campaign', () => {
  const publish = async (assetId: string) => {
    seed({
      posting_defaults: [
        { account_id: BRAND_A, venue_location: 'Leatherhead', venue_latitude: 51.29, venue_longitude: -0.33 },
      ],
      meta_campaigns: [
        {
          id: 'campaign-1',
          account_id: BRAND_A,
          name: 'Lunch',
          objective: 'OUTCOME_TRAFFIC',
          special_ad_category: 'NONE',
          budget_type: 'DAILY',
          budget_amount: 10,
          geo_radius_miles: 3,
          campaign_kind: 'evergreen',
          start_date: '2027-04-01',
          end_date: '2027-04-10',
          status: 'DRAFT',
          destination_url: 'https://vip-club.uk/ma123',
        },
      ],
      ads: [{ id: 'ad-1', adset_id: 'adset-1' }],
      ad_sets: [
        {
          ...adSetFor([{ ...adFor(assetId), id: 'ad-1', utm_content_key: 'lunch-1' }]),
          id: 'adset-1',
          campaign_id: 'campaign-1',
          phase_start: '2027-04-01',
          phase_end: '2027-04-10',
        },
      ],
    });
    const { publishCampaign } = await import('@/app/(app)/campaigns/[id]/actions');
    return publishCampaign('campaign-1', { budgetType: 'DAILY', budgetAmount: 10, startDate: '2027-04-01', endDate: '2027-04-10' });
  };

  it("sends the brand's own image to Meta", async () => {
    await publish(ASSET_A);

    expect(state.db.signed).toContain(pathOf(ASSET_A, BRAND_A));
  });

  it("never signs or sends another brand's image", async () => {
    const marketing = await import('@/lib/meta/marketing');

    const result = await publish(ASSET_B);

    expect(result.error).toBeDefined();
    expect(state.db.signed).toEqual([]);
    expect(marketing.uploadMetaImage).not.toHaveBeenCalled();
  });
});

describe('materialising weekly food windows', () => {
  const materialise = async (assetId: string) => {
    seed({
      meta_campaigns: [
        {
          id: 'campaign-1',
          account_id: BRAND_A,
          meta_campaign_id: 'meta-campaign',
          name: 'Roast',
          budget_amount: 200,
          campaign_kind: 'food_booking',
          status: 'ACTIVE',
          destination_url: 'https://l.the-anchor.pub/ma1',
          source_snapshot: {
            brief: {
              services: [
                { serviceKey: 'sunday_roast', enabled: true, days: ['sunday'], startLocal: '13:00', endLocal: '18:00', lastOrdersLocal: '17:30' },
              ],
              bookingUrl: 'https://www.the-anchor.pub/book',
              serviceBookingUrls: {},
              foodHooks: [],
              weeks: 2,
              dayWeighting: 'even',
            },
            campaignStartDate: '2026-06-09',
          },
        },
      ],
      ad_sets: [
        {
          ...adSetFor([adFor(assetId)]),
          id: 'template',
          campaign_id: 'campaign-1',
          meta_adset_id: 'meta-template',
          service_key: 'sunday_roast',
          decision_stage: 'morning_commit',
          phase_start: '2026-06-14',
        },
      ],
    });
    const { materialiseFoodWindowsForCampaign } = await import('@/lib/campaigns/food-materialise');
    return materialiseFoodWindowsForCampaign({ campaignId: 'campaign-1', referenceIso: '2026-06-14T01:00:00.000Z' });
  };

  it("uses the brand's own image", async () => {
    await materialise(ASSET_A);

    expect(state.db.signed).toContain(pathOf(ASSET_A, BRAND_A));
  });

  it("never signs another brand's image", async () => {
    await materialise(ASSET_B).catch(() => undefined);

    expect(state.db.signed).toEqual([]);
  });
});

describe('approving a copy rewrite', () => {
  const approve = async (assetId: string) => {
    seed({
      meta_optimisation_actions: [
        {
          id: 'action-1',
          account_id: BRAND_A,
          campaign_id: 'campaign-1',
          adset_id: 'adset-1',
          ad_id: 'ad-1',
          action_type: 'copy_rewrite',
          status: 'planned',
          recommendation_payload: {
            proposed: { headline: 'Book a table', primaryText: 'Book a table for lunch with us.', description: 'Reserve now' },
          },
        },
      ],
      meta_campaigns: [
        {
          id: 'campaign-1',
          account_id: BRAND_A,
          name: 'Campaign 7Q',
          destination_url: 'https://l.the-anchor.pub/ma1',
          campaign_kind: 'evergreen',
          source_snapshot: null,
        },
      ],
      ads: [{ id: 'ad-1', adset_id: 'adset-1', meta_ad_id: 'meta-ad', name: 'Ad', status: 'ACTIVE', media_asset_id: assetId }],
      ad_sets: [{ id: 'adset-1', campaign_id: 'campaign-1', meta_adset_id: 'meta-adset', name: 'Set' }],
    });
    const { applyOptimisationRecommendation } = await import('@/app/(app)/campaigns/actions');
    return applyOptimisationRecommendation('action-1');
  };

  it("reuses the brand's own image", async () => {
    await approve(ASSET_A);

    expect(state.db.signed).toContain(pathOf(ASSET_A, BRAND_A));
  });

  it("never signs another brand's image", async () => {
    const result = await approve(ASSET_B);

    expect(result).toHaveProperty('error');
    expect(state.db.signed).toEqual([]);
  });
});
