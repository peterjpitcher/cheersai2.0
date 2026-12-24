import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Settings reads several things at once. One failing read shows a note in its own
// panel; Billing and the other panels still render.

const reads = {
  settings: vi.fn(async (): Promise<unknown> => ({ brand: {}, posting: {} })),
  linkInBio: vi.fn(async (): Promise<unknown> => ({ profile: null, tiles: [] })),
  media: vi.fn(async (): Promise<unknown[]> => []),
  team: vi.fn(async (): Promise<unknown[]> => []),
  connection: vi.fn(async (): Promise<unknown> => ({})),
};

vi.mock('@/lib/signup/switch', () => ({ getSelfServeSignupSwitch: async () => 'closed' }));
vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({ features: { managementImport: true }, role: 'owner', supabase: {}, accountId: 'a1', user: { id: 'u1' } }),
}));
vi.mock('@/lib/settings/owner-access', () => ({ isBrandOwnerMember: async () => false }));
vi.mock('@/components/layout/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/features/settings/brand-voice-form', () => ({ BrandVoiceForm: () => 'brand-voice-form' }));
vi.mock('@/features/settings/posting-defaults-form', () => ({ PostingDefaultsForm: () => 'posting-form' }));
vi.mock('@/features/settings/management-connection-form', () => ({ ManagementConnectionForm: () => 'connection-form' }));
vi.mock('@/features/settings/link-in-bio', () => ({ LinkInBioSettingsSection: () => 'link-in-bio-section' }));
vi.mock('@/features/settings/team-section', () => ({ TeamSection: () => 'team-section' }));
vi.mock('@/features/settings/billing-section', () => ({ BillingSection: () => 'billing-section' }));
vi.mock('@/components/layout/scroll-to-hash', () => ({ ScrollToHash: () => 'scroll-to-hash' }));
vi.mock('@/features/settings/venue-data-section', () => ({ VenueDataSection: () => null }));
vi.mock('@/lib/link-in-bio/profile', () => ({ getLinkInBioProfileWithTiles: () => reads.linkInBio() }));
vi.mock('@/lib/link-in-bio/stats', () => ({ getLinkPageStats: async () => null }));
vi.mock('@/lib/library/data', () => ({ listMediaAssets: () => reads.media() }));
vi.mock('@/lib/management-app/data', () => ({ getManagementConnectionSummary: () => reads.connection() }));
vi.mock('@/lib/settings/data', () => ({ getOwnerSettings: () => reads.settings() }));
vi.mock('@/app/(app)/settings/team-actions', () => ({ listTeam: () => reads.team(), listTeamInvitations: async () => [] }));
vi.mock('@/lib/billing/overview', () => ({
  BILLING_TRIAL_DAYS: 14,
  billingPlanOptions: () => [],
  getBillingOverview: async () => ({ state: 'active' }),
}));

const { default: SettingsPage } = await import('@/app/(app)/settings/page');

const render = async (): Promise<string> => renderToStaticMarkup(await SettingsPage({}));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('Settings keeps going when one read fails', () => {
  it.each([
    ['settings', 'Your brand voice could not be loaded', 'brand-voice-form'],
    ['linkInBio', 'Your link in bio page could not be loaded', 'link-in-bio-section'],
    ['team', 'Your team could not be loaded', 'team-section'],
    ['connection', 'The management app connection could not be loaded', 'connection-form'],
    ['media', 'Your pictures could not be loaded', 'no-such-marker'],
  ] as const)('a failed %s read shows a note and leaves Billing', async (key, note, gone) => {
    reads[key].mockRejectedValueOnce(new Error('database unavailable'));
    const html = await render();
    expect(html).toContain(note);
    expect(html).toContain('billing-section');
    expect(html).not.toContain(gone);
  });

  it('goes to the section named in the address once the page has loaded, even a failed one', async () => {
    reads.connection.mockRejectedValueOnce(new Error('database unavailable'));
    const html = await render();
    expect(html).toContain('scroll-to-hash');
    expect(html).toContain('id="management-app-connection"');
    // The navigation entry and the old link in bio address both point here.
    expect(html).toContain('id="link-in-bio"');
  });
});
