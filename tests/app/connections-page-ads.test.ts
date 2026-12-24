import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const status = vi.fn();
const nothing = () => null;

vi.mock('@/app/(app)/connections/actions-ads', () => ({ getAdAccountSetupStatus: () => status() }));
vi.mock('@/env', () => ({ featureFlags: { connectionDiagnostics: false } }));
vi.mock('@/lib/auth/roles', () => ({ isOwner: () => true }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ features: { paidAds: true } }) }));
vi.mock('@/features/connections/connection-cards', () => ({ ConnectionCards: () => createElement('p', null, 'account cards') }));
vi.mock('@/features/connections/connection-diagnostics', () => ({ ConnectionDiagnostics: nothing }));
vi.mock('@/features/connections/google-connection-card', () => ({ GoogleConnectionCard: nothing }));
vi.mock('@/features/connections/connection-oauth-handler', () => ({ ConnectionOAuthHandler: nothing }));
vi.mock('@/features/connections/linkedin-connection-card', () => ({ LinkedInConnectionCard: nothing }));
vi.mock('@/features/connections/pinterest-connection-card', () => ({ PinterestConnectionCard: nothing }));
vi.mock('@/features/campaigns/AdAccountSetup', () => ({ AdAccountSetup: () => createElement('p', null, 'ad setup') }));
vi.mock('@/features/campaigns/MetaConversionSetup', () => ({ MetaConversionSetup: nothing }));
vi.mock('@/components/layout/PageHeader', () => ({ PageHeader: nothing }));

const { default: ConnectionsPage } = await import('@/app/(app)/connections/page');

describe('connections page when the ads status cannot be read', () => {
  it('says so in that panel and keeps the accounts', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    status.mockRejectedValue(new Error('database unreachable'));
    const html = renderToStaticMarkup(await ConnectionsPage());
    expect(html).toContain('account cards');
    expect(html).toContain('Your Meta Ads connection could not be loaded');
    expect(html).not.toContain('ad setup');
  });
});
