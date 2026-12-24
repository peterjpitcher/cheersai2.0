// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LinkInBioPage from '@/app/(app)/link-in-bio/page';
import HelpPage from '@/app/help/[[...slug]]/page';
import manifest from '@/app/manifest';
import PrivacyPage, { generateMetadata as privacyMetadata } from '@/app/(public)/privacy/page';
import TermsPage, { generateMetadata as termsMetadata } from '@/app/terms/page';
import { generateMetadata as dpaMetadata } from '@/app/data-processing/page';

vi.mock('@/features/marketing/public-page', () => ({
  PublicPage: ({ intro, children }: { intro?: React.ReactNode; children: React.ReactNode }) => <div>{intro}{children}</div>,
}));
vi.mock('@/features/legal/legal-page', async (original) => ({
  ...(await original<typeof import('@/features/legal/legal-page')>()),
  LegalPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/app/help/first-post-link', () => ({ FirstPostHelpLink: () => null, HELP_LINK: '' }));

afterEach(cleanup);

const text = () => document.body.textContent ?? '';

describe('help centre', () => {
  it('covers every platform and feature, with no search box', async () => {
    render(await HelpPage({ params: Promise.resolve({}) }));
    for (const topic of ['Facebook', 'Instagram', 'LinkedIn', 'Pinterest', 'Google', 'Link in bio', 'Tournaments', 'Drafts and Trash', 'When a post fails']) {
      expect(text(), topic).toContain(topic);
    }
    expect(text()).toContain('only switched on for some venues');
    expect(document.querySelector('input')).toBeNull();
    expect(text()).not.toMatch(/historic help|command centre/i);
  });
});

describe('legal pages', () => {
  it.each([
    ['/terms', termsMetadata],
    ['/privacy', privacyMetadata],
    ['/data-processing', dpaMetadata],
  ])('%s gives its own canonical address', (path, metadata) => {
    const canonical = String(metadata().alternates?.canonical);
    expect(canonical).toMatch(new RegExp(`^https?://[^/]+${path}$`));
    expect(metadata().openGraph).toMatchObject({ url: canonical });
  });

  it('shows the plans as the terms have always listed them', () => {
    render(<TermsPage />);
    const rows = screen.getAllByRole('row').map((row) => Array.from(row.children, (cell) => cell.textContent));
    expect(rows).toEqual([
      ['', 'Starter', 'Professional', 'Group'],
      ['Price a month', '£29.99', '£59.99', 'By agreement'],
      ['Price a year', '£323.89', '£647.89', 'By agreement'],
      ['Venues', '1', '1', 'Several'],
      ['Published posts a month', '120', '400', 'Agreed'],
      ['AI generations a month', '150', '500', 'Agreed'],
      ['Media storage', '2 GB', '10 GB', 'Agreed'],
      ['Team seats', '2', '5', 'Agreed'],
      ['Support', 'Email and WhatsApp', 'Priority email and WhatsApp', 'Named contact'],
    ]);
  });

  it('names every platform the app posts to in the privacy notice', () => {
    render(<PrivacyPage />);
    for (const name of ['Meta.', 'LinkedIn.', 'Pinterest.', 'Google.']) {
      expect(screen.getByText(name, { selector: 'strong' })).toBeInTheDocument();
    }
  });
});

describe('web app manifest', () => {
  it('opens the app, not an old sign-in address', () => {
    expect(manifest()).toMatchObject({ short_name: 'Cheers', start_url: '/planner' });
  });
});

describe('the old link in bio address', () => {
  it('sends bookmarks to the Settings section', () => {
    let thrown: unknown;
    try {
      LinkInBioPage();
    } catch (error) {
      thrown = error;
    }
    expect((thrown as { digest?: string }).digest).toContain(';/settings#link-in-bio;');
  });
});
