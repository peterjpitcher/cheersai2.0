/** Shared module mocks for the money safety tests. Import before the code under test. */
import { vi } from 'vitest';

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    accountId: 'brand-1', role: 'owner', features: { paidAds: true }, user: { id: 'user-1' }, supabase: {},
  }),
}));
vi.mock('@/lib/billing/entitlement-server', () => ({
  assertEntitled: vi.fn(),
  EntitlementError: class EntitlementError extends Error {},
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/meta/ad-account-tokens', () => ({
  getMetaAdAccountTokens: async () => ({ accessToken: 'token', conversionsApiToken: null }),
}));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/publishing/audit', () => ({ logPublishAuditEvent: vi.fn() }));
vi.mock('@/lib/meta/marketing', () => ({
  createMetaCampaign: vi.fn(),
  createMetaAdSet: vi.fn(),
  createMetaAdCreative: vi.fn(),
  createMetaAd: vi.fn(),
  uploadMetaImage: vi.fn(),
  pauseMetaObject: vi.fn(),
  setMetaObjectStatus: vi.fn(),
  readMetaObjectStatus: vi.fn(),
  readMetaBudget: vi.fn(),
  updateMetaBudget: vi.fn(),
  fetchMetaObjectInsights: vi.fn(),
  fetchMetaAdAccountSpendStatus: vi.fn(),
  fetchMetaAdSetSchedule: vi.fn(),
  searchMetaGeoLocations: vi.fn(),
  MetaApiError: class MetaApiError extends Error {
    constructor(message: string, public code: number, public subcode?: number) {
      super(message);
    }
  },
}));
vi.mock('@/lib/campaigns/management-tracking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/campaigns/management-tracking')>()),
  collectManagementMetaAdVariants: () => [],
  ensureManagementMetaAdVariantLinks: async (input: { sourceSnapshot: unknown }) => input.sourceSnapshot ?? {},
}));
