// @vitest-environment jsdom
// G1: the public link-in-bio page must render an override-only banner
// (textOverride set, proximity label null) on a campaign card. Previously
// the gate required both `bannerConfig` AND `bannerLabel`, which silently
// hid override-only banners that the planner preview happily showed.
import { afterEach, describe, it, expect } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { LinkInBioPublicPage } from './link-in-bio-public-page';
import type { PublicLinkInBioPageData, PublicWebsiteEvent } from '@/lib/link-in-bio/types';

afterEach(() => {
  cleanup();
});

function buildData(overrides: Partial<PublicLinkInBioPageData['campaigns'][number]>): PublicLinkInBioPageData {
  const baseCampaign: PublicLinkInBioPageData['campaigns'][number] = {
    id: 'c1',
    campaignId: 'c1',
    name: 'Spring Special',
    campaignType: 'event',
    scheduledFor: '2026-05-07T18:00:00.000Z',
    endAt: '2026-05-08T22:00:00.000Z',
    linkUrl: 'https://example.com',
    ctaLabel: 'Book now',
    summary: 'Seasonal offer',
    displayStartsAt: '2026-05-08T18:00:00.000Z',
    displayEndsAt: '2026-05-08T22:00:00.000Z',
    slotLabel: null,
    media: {
      url: 'https://mock.supabase.co/x.jpg',
      mediaType: 'image',
      shape: 'square',
    },
    bannerConfig: null,
    bannerLabel: null,
  };

  return {
    profile: {
      accountId: 'a1',
      slug: 'demo',
      displayName: 'Demo',
      bio: null,
      logoUrl: null,
      heroMediaId: null,
      theme: {},
      phoneNumber: null,
      whatsappNumber: null,
      bookingUrl: null,
      menuUrl: null,
      parkingUrl: null,
      directionsUrl: null,
      facebookUrl: null,
      instagramUrl: null,
      websiteUrl: null,
      template: 'classic',
      fontFamily: 'inter',
      isPublished: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    tiles: [],
    logoMedia: null,
    heroMedia: null,
    campaigns: [{ ...baseCampaign, ...overrides }],
  };
}

describe('<LinkInBioPublicPage /> banner rendering [G1]', () => {
  it('renders an override-only banner when bannerLabel is null but textOverride is set', () => {
    const data = buildData({
      bannerConfig: {
        enabled: true,
        position: 'bottom',
        bgColour: '#000000',
        textColour: '#FFFFFF',
        textOverride: 'BANK HOLIDAY',
      },
      bannerLabel: null,
    });

    render(<LinkInBioPublicPage data={data} />);

    expect(screen.getByText('BANK HOLIDAY')).toBeInTheDocument();
  });

  it('renders the proximity label when bannerLabel is set and override is empty', () => {
    const data = buildData({
      bannerConfig: {
        enabled: true,
        position: 'bottom',
        bgColour: '#000000',
        textColour: '#FFFFFF',
        textOverride: null,
      },
      bannerLabel: 'TODAY',
    });

    render(<LinkInBioPublicPage data={data} />);

    // One label, not one on the picture and another beside it.
    expect(screen.getAllByText('TODAY')).toHaveLength(1);
  });

  it('does not render a banner when bannerConfig is null', () => {
    const data = buildData({
      bannerConfig: null,
      bannerLabel: null,
    });

    data.campaigns[0]!.bannerLabel = 'TODAY';
    render(<LinkInBioPublicPage data={data} />);

    expect(screen.queryByText('TODAY')).not.toBeInTheDocument();
  });

  it('renders the configured logo', () => {
    const data = buildData({
      bannerConfig: null,
      bannerLabel: null,
    });
    data.profile.logoUrl = 'logos/demo.png';
    data.logoMedia = { url: 'https://mock.supabase.co/logo.png' };

    render(<LinkInBioPublicPage data={data} />);

    expect(screen.getByAltText('Demo logo')).toHaveAttribute('src', 'https://mock.supabase.co/logo.png');
    expect(screen.getByRole('heading', { level: 1, name: 'Demo' })).toHaveClass('sr-only');
  });

  it.each([
    [undefined, 'grid-cols-3'],
    ['single', 'grid-cols-1'],
  ])('lays out the other actions for the %s setting', (quickActionLayout, columns) => {
    const data = buildData({});
    data.campaigns = [];
    data.profile.theme = { quickActionLayout: quickActionLayout as 'single' | undefined };
    data.profile.bookingUrl = 'https://example.com/book';
    data.profile.menuUrl = 'https://example.com/menu';

    render(<LinkInBioPublicPage data={data} />);

    expect(screen.getByRole('link', { name: /see our menu/i }).parentElement).toHaveClass(columns);
  });
});

// The page renders on the server, which runs in UTC on Vercel. Reading times
// in the runtime's zone showed a 7pm event in British Summer Time as 6pm, so
// every case runs with the runtime zone set to UTC, London and New York.
describe('<LinkInBioPublicPage /> times on the London clock', () => {
  const originalTimeZone = process.env.TZ;
  const RUNTIME_ZONES = ['UTC', 'Europe/London', 'America/New_York'];

  afterEach(() => {
    process.env.TZ = originalTimeZone;
  });

  function websiteEvent(id: string, startsAt: string): PublicWebsiteEvent {
    return {
      id,
      slug: id,
      name: `Event ${id}`,
      startsAt,
      status: 'scheduled',
      categoryLabel: null,
      summary: null,
      imageUrl: null,
      ctaUrl: `https://l.the-anchor.pub/${id}`,
      ctaLabel: 'Book now',
    };
  }

  function timingsShown(data: PublicLinkInBioPageData): string[] {
    const { container } = render(<LinkInBioPublicPage data={data} />);
    // A card's timing line is a calendar icon and the text beside it: a <p> on
    // campaign cards, a <span> on event cards. The other calendar icons sit in
    // <div>s (the "Event" badge and the no-picture placeholder).
    const timings = Array.from(
      container.querySelectorAll('p > svg.lucide-calendar-days, span > svg.lucide-calendar-days'),
    ).map((icon) => icon.parentElement?.textContent?.trim() ?? '')
      // A row with no picture shows the same icon with no words beside it.
      .filter(Boolean);
    cleanup();
    return timings;
  }

  it.each(RUNTIME_ZONES)('shows "What\'s on" events at their London time (runtime zone %s)', (zone) => {
    process.env.TZ = zone;
    const data = buildData({ bannerConfig: null, bannerLabel: null });
    data.campaigns = [];
    data.websiteEvents = [
      // What the data layer sends: London time with its offset.
      websiteEvent('summer', '2026-10-07T19:00:00.000+01:00'),
      // The same kind of instant written in UTC.
      websiteEvent('summer-utc', '2026-10-16T18:00:00.000Z'),
      // After the clocks go back on 25 October.
      websiteEvent('winter', '2026-11-04T19:00:00.000+00:00'),
      // 23:30 UTC on 7 October is half past midnight on the 8th in London.
      websiteEvent('after-midnight', '2026-10-07T23:30:00.000Z'),
      // Midnight London means no time was set, so only the date shows.
      websiteEvent('date-only', '2026-10-09T00:00:00.000+01:00'),
    ];

    expect(timingsShown(data)).toEqual([
      'Wed 7 Oct at 7pm',
      'Fri 16 Oct at 7pm',
      'Wed 4 Nov at 7pm',
      'Thu 8 Oct at 12:30am',
      'Fri 9 Oct',
    ]);
  });

  it.each(RUNTIME_ZONES)('shows campaign dates at their London time (runtime zone %s)', (zone) => {
    process.env.TZ = zone;
    const event = buildData({
      bannerConfig: null,
      bannerLabel: null,
      displayStartsAt: '2026-10-07T19:30:00.000+01:00',
    });
    expect(timingsShown(event)).toEqual(['Wed 7 Oct at 7:30pm']);

    const weekly = buildData({
      bannerConfig: null,
      bannerLabel: null,
      campaignType: 'weekly',
      displayStartsAt: '2026-10-08T18:00:00.000Z',
    });
    expect(timingsShown(weekly)).toEqual(['Thursday at 7pm']);
  });
});
