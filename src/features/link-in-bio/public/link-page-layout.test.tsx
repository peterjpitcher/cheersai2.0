// @vitest-environment jsdom
// What a visitor on a phone gets from the public page: order, targets, headings and links.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/lib/link-in-bio/click-tracking', () => ({ trackTileClick: vi.fn() }));

import { LinkInBioPublicPage } from './link-in-bio-public-page';
import type { PublicLinkInBioPageData, PublicWebsiteEvent } from '@/lib/link-in-bio/types';

// Thursday 24 December 2026, lunchtime in London.
const NOW = new Date('2026-12-24T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function data(overrides: Partial<PublicLinkInBioPageData> = {}, profile: Partial<PublicLinkInBioPageData['profile']> = {}): PublicLinkInBioPageData {
  return {
    profile: {
      accountId: 'a1', slug: 'demo', displayName: 'Demo Arms', bio: 'A pub by the river', logoUrl: null, heroMediaId: null,
      theme: {}, phoneNumber: '01753 682707', whatsappNumber: '07700 900123', bookingUrl: 'https://demo.example/book',
      menuUrl: 'https://demo.example/menu?table=1', parkingUrl: 'https://demo.example/parking?utm_source=own',
      directionsUrl: 'https://maps.google.com/?q=demo', facebookUrl: 'https://facebook.com/demo', instagramUrl: null,
      websiteUrl: 'https://demo.example', template: 'classic', fontFamily: 'inter', isPublished: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      ...profile,
    },
    tiles: [],
    campaigns: [],
    websiteEvents: [],
    logoMedia: null,
    heroMedia: null,
    ...overrides,
  };
}

function event(id: string, name: string, startsAt: string): PublicWebsiteEvent {
  return { id, slug: id, name, startsAt, status: 'scheduled', categoryLabel: null, summary: null, imageUrl: null, ctaUrl: `https://demo.example/events/${id}`, ctaLabel: 'Book now' };
}

const tile = (id: string, title: string, ctaUrl: string) => ({ id, title, subtitle: null, ctaLabel: 'Visit', ctaUrl, tileType: 'link' as const, embedData: null, media: null });

const campaign = (campaignType: string) => ({
  id: 'c1', campaignId: 'c1', name: 'Fresh cakes', campaignType, scheduledFor: '2026-12-24T11:00:00+00:00',
  endAt: '2026-12-24T23:59:00+00:00', linkUrl: 'https://demo.example/cakes', ctaLabel: 'See more', summary: null,
  displayStartsAt: '2026-12-24T11:00:00+00:00', displayEndsAt: null, slotLabel: null,
  media: { url: '/c.webp', mediaType: 'image' as const, shape: 'square' as const },
});

const links = () => screen.getAllByRole('link');
const link = (name: RegExp) => screen.getByRole('link', { name });
const href = (name: RegExp) => new URL(link(name).getAttribute('href') as string);

describe('public page on a phone', () => {
  it('puts Book a table first, as a full width button', () => {
    render(<LinkInBioPublicPage data={data()} />);
    expect(links()[0]).toHaveTextContent('Book a table');
    expect(links()[0]).toHaveClass('w-full');
  });

  it('puts the action the owner picked first', () => {
    render(<LinkInBioPublicPage data={data({}, { theme: { primaryAction: 'menu' } })} />);
    expect(links()[0]).toHaveTextContent('See our menu');
  });

  it('always has one page heading and a main landmark, with or without a logo', () => {
    render(<LinkInBioPublicPage data={data({ logoMedia: { url: '/logo.webp' } })} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Demo Arms');
    expect(screen.getByRole('main')).toBeInTheDocument();
  });

  it('gives every link a target at least 44 px tall and lets labels wrap', () => {
    render(<LinkInBioPublicPage data={data({ tiles: [tile('t1', 'Private hire', 'https://demo.example/hire')], websiteEvents: [event('e1', 'Quiz', '2026-12-30T19:00:00+00:00')] })} />);
    for (const element of links()) expect(element.className).toMatch(/min-h-(11|12|14|20)\b/);
    expect(link(/whatsapp us/i).innerHTML).not.toContain('truncate');
  });

  it('opens phone, WhatsApp and map links in place, and web links in a new tab', () => {
    render(<LinkInBioPublicPage data={data()} />);
    for (const name of [/call us/i, /whatsapp us/i, /find us/i]) expect(link(name)).not.toHaveAttribute('target');
    expect(link(/book a table/i)).toHaveAttribute('target', '_blank');
    expect(link(/book a table/i)).toHaveAttribute('rel', 'noopener');
  });

  it('dials and messages a number saved in the UK form', () => {
    render(<LinkInBioPublicPage data={data()} />);
    expect(link(/whatsapp us/i)).toHaveAttribute('href', 'https://wa.me/447700900123');
    expect(link(/call us/i)).toHaveAttribute('href', 'tel:+441753682707');
  });

  it('tags web links that have no campaign tags, and leaves others alone', () => {
    render(<LinkInBioPublicPage data={data()} />);
    expect(href(/book a table/i).searchParams.get('utm_source')).toBe('instagram');
    expect(href(/book a table/i).searchParams.get('utm_medium')).toBe('bio');
    expect(href(/book a table/i).searchParams.get('utm_campaign')).toBe('link_in_bio');
    expect(href(/see our menu/i).searchParams.get('table')).toBe('1');
    expect(href(/book parking/i).search).toBe('?utm_source=own');
    expect(href(/facebook/i).search).toBe('');
    expect(href(/find us/i).search).toBe('?q=demo');
  });

  it('shows quick links above events, and hides a tile that goes nowhere', () => {
    render(<LinkInBioPublicPage data={data({ tiles: [tile('t1', 'Private hire', 'https://demo.example/hire'), tile('t2', 'Coming soon', '')], websiteEvents: [event('e1', 'Quiz', '2026-12-30T19:00:00+00:00')] })} />);
    const text = screen.getByRole('main').textContent as string;
    expect(text.indexOf('Private hire')).toBeLessThan(text.indexOf('Quiz'));
    expect(text).not.toContain('Coming soon');
  });

  it('folds a weekly event into one row and links to the rest after three', () => {
    render(<LinkInBioPublicPage data={data({ websiteEvents: [
      event('d1', 'Darts night', '2026-12-31T19:00:00+00:00'),
      event('d2', 'Darts night', '2027-01-07T19:00:00+00:00'),
      event('q', 'Quiz', '2027-01-08T19:00:00+00:00'),
      event('b', 'Bingo', '2027-01-09T19:00:00+00:00'),
      event('k', 'Karaoke', '2027-01-10T19:00:00+00:00'),
    ] })} />);
    expect(screen.getAllByText('Darts night')).toHaveLength(1);
    expect(screen.getByText(/Every Thursday/)).toBeInTheDocument();
    expect(screen.getByText('Karaoke').closest('details')).not.toBeNull();
  });

  it('keeps the other events on the page rather than guessing where the website lists them', () => {
    render(<LinkInBioPublicPage data={data({ websiteEvents: ['a', 'b', 'c', 'd'].map((id, index) => event(id, `Event ${id}`, `2027-01-0${index + 1}T19:00:00+00:00`)) }, { websiteUrl: 'https://demo.example' })} />);
    expect(screen.queryByRole('link', { name: /see all events/i })).not.toBeInTheDocument();
    expect(screen.getByText('See all events').closest('details')).toHaveTextContent('Event d');
  });

  const darts = (id: string, date: string, extra: Partial<PublicWebsiteEvent> = {}) =>
    ({ ...event(id, 'Darts night', `${date}T19:00:00+00:00`), ...extra });

  it.each([
    ['fortnightly', ['2026-12-31', '2027-01-14']],
    ['monthly', ['2026-12-31', '2027-01-28']],
  ])('does not call a %s event weekly', (_how, dates) => {
    render(<LinkInBioPublicPage data={data({ websiteEvents: dates.map((date) => darts(date, date)) })} />);
    expect(screen.getAllByText('Darts night')).toHaveLength(2);
    expect(screen.queryByText(/Every/)).not.toBeInTheDocument();
  });

  it('folds weekly dates across the clock change', () => {
    render(<LinkInBioPublicPage data={data({ websiteEvents: [
      { ...event('a', 'Darts night', '2027-03-25T19:00:00+00:00') },
      { ...event('b', 'Darts night', '2027-04-01T19:00:00+01:00') },
    ] })} />);
    expect(screen.getAllByText('Darts night')).toHaveLength(1);
  });

  it.each([
    ['sold out', { soldOut: true }],
    ['marked sold out', { status: 'sold_out' }],
    ['postponed', { status: 'postponed' }],
  ])('shows the first date that can be booked when the next one is %s', (_how, extra) => {
    render(<LinkInBioPublicPage data={data({ websiteEvents: [darts('full', '2026-12-31', extra), darts('open', '2027-01-07')] })} />);
    expect(screen.getByRole('link', { name: /darts night/i }).getAttribute('href')).toContain('/events/open');
  });

  it.each(['instant', 'something_new'])('shows no time for a %s campaign', (campaignType) => {
    render(<LinkInBioPublicPage data={data({ campaigns: [campaign(campaignType)] })} />);
    const row = screen.getByRole('link', { name: /fresh cakes/i });
    expect(row).not.toHaveTextContent(/on now|tonight|today|24 Dec/i);
  });

  it('keeps event wording for an event campaign', () => {
    render(<LinkInBioPublicPage data={data({ campaigns: [campaign('event')] })} />);
    expect(screen.getByRole('link', { name: /fresh cakes/i })).toHaveTextContent('On now');
  });

  it('gives thumbnails no description of their own', () => {
    const { container } = render(<LinkInBioPublicPage data={data({
      websiteEvents: [{ ...event('e1', 'Quiz', '2026-12-30T19:00:00+00:00'), imageUrl: '/e.webp' }],
      campaigns: [campaign('event')],
    })} />);
    for (const image of container.querySelectorAll('a img')) expect(image.getAttribute('alt')).toBe('');
    expect(container.querySelectorAll('a img')).toHaveLength(2);
  });

  it('has no WhatsApp or call button for a number that cannot be right', () => {
    render(<LinkInBioPublicPage data={data({}, { whatsappNumber: '7700 900123', phoneNumber: '1753 682707' })} />);
    expect(screen.queryByRole('link', { name: /whatsapp us|call us/i })).not.toBeInTheDocument();
  });

  it('says when an event is tonight, tomorrow or on now', () => {
    render(<LinkInBioPublicPage data={data({ websiteEvents: [
      event('a', 'Lunch club', '2026-12-24T11:00:00+00:00'),
      event('b', 'Carols', '2026-12-24T19:00:00+00:00'),
      event('c', 'Boxing', '2026-12-25T13:00:00+00:00'),
    ] })} />);
    const text = screen.getByRole('main').textContent as string;
    expect(text).toContain('On now');
    expect(text).toContain('Tonight at 7pm');
    expect(text).toContain('Tomorrow at 1pm');
    expect(text).not.toContain('Upcoming event');
  });

  it.each(['classic', 'grid', 'magazine', 'minimal'] as const)('lays out the %s template', (template) => {
    render(<LinkInBioPublicPage data={data({ heroMedia: { url: '/hero.webp', shape: 'square' }, tiles: [tile('t1', 'Private hire', 'https://demo.example/hire')] }, { template })} />);
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('data-template', template);
    expect(links()[0]).toHaveTextContent('Book a table');
    expect(Boolean(main.querySelector('img[src="/hero.webp"]'))).toBe(template !== 'minimal');
    expect((main.textContent as string).includes('A pub by the river')).toBe(template !== 'minimal');
    const tiles = screen.getByRole('list', { name: 'Quick links' });
    expect(tiles.classList.contains('grid-cols-2')).toBe(template === 'grid' || template === 'magazine');
  });
});
