import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const status = vi.fn();
const owner = vi.fn(() => true);
const nothing = () => null;

vi.mock('@/app/(app)/connections/actions-ads', () => ({ getAdAccountSetupStatus: () => status() }));
vi.mock('@/env', () => ({ featureFlags: { connectionDiagnostics: false } }));
vi.mock('@/lib/auth/roles', () => ({ isOwner: () => owner() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ features: { paidAds: true } }) }));
vi.mock('@/features/connections/connection-cards', () => ({ ConnectionCards: () => createElement('p', null, 'account cards') }));
vi.mock('@/features/connections/connection-diagnostics', () => ({ ConnectionDiagnostics: nothing }));
vi.mock('@/features/connections/google-connection-card', () => ({ GoogleConnectionCard: nothing }));
vi.mock('@/features/connections/connection-oauth-handler', () => ({ ConnectionOAuthHandler: nothing }));
vi.mock('@/features/connections/linkedin-connection-card', () => ({ LinkedInConnectionCard: nothing }));
vi.mock('@/features/connections/pinterest-connection-card', () => ({ PinterestConnectionCard: nothing }));
vi.mock('@/features/campaigns/AdAccountSetup', () => ({ AdAccountSetup: () => createElement('p', null, 'ad setup') }));
vi.mock('@/features/campaigns/MetaConversionSetup', () => ({ MetaConversionSetup: () => createElement('p', null, 'conversion form') }));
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

describe('connections page', () => {
  it('shows the conversion settings to an owner only, and no talk of tokens', async () => {
    status.mockResolvedValue({ setupComplete: true });
    const forOwner = renderToStaticMarkup(await ConnectionsPage());
    expect(forOwner).toContain('conversion form');
    expect(forOwner).not.toMatch(/token|Edge Functions/i);

    owner.mockReturnValue(false);
    expect(renderToStaticMarkup(await ConnectionsPage())).not.toContain('conversion form');
  });
});
