import { describe, expect, it } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';
import { NO_BOOKING_LINK, NO_BRAND_NAME, NO_RUGBY_PAGES, readTournamentBrand } from '@/lib/tournament/brand';
import { buildTournamentContentPayload } from '@/lib/tournament/generate';

/** Tournament posts carry the brand's own name, booking link and colour. */

const ANCHOR_ACCOUNT = '91fda684-2801-4abb-980e-f42cec017cef';
const ANCHOR_LINK = 'https://www.the-anchor.pub/book-table';

function read(profile: Row | null, sport: 'football' | 'rugby_union' = 'football', accountId = 'acc-1', accountName = 'Account name') {
  const db = filteringDb({
    link_in_bio_profiles: profile ? [{ account_id: accountId, ...profile }] : [],
    accounts: [{ id: accountId, display_name: accountName }],
  });
  return readTournamentBrand(db.client as never, accountId, sport);
}

describe('the tournament brand', () => {
  it("reads The Anchor's settings, for football and rugby", async () => {
    const settings = { display_name: 'The Anchor', booking_url: ANCHOR_LINK, theme: { secondaryColor: '#c9952e' } };
    const expected = {
      problem: null,
      brand: { name: 'The Anchor', bookingUrl: ANCHOR_LINK, accentColour: '#c9952e', footerNote: 'We stay open past closing on busy match nights.' },
    };

    expect(await read(settings, 'football', ANCHOR_ACCOUNT)).toEqual(expected);
    expect(await read(settings, 'rugby_union', ANCHOR_ACCOUNT)).toEqual(expected);
  });

  it.each([
    ['no profile', null],
    ['no link', { booking_url: null }],
    ['a link that is not secure', { booking_url: 'http://venue.example/book' }],
  ])('asks for a booking link with %s', async (_name, profile) => {
    expect(await read(profile)).toEqual({ brand: null, problem: NO_BOOKING_LINK });
  });

  it('falls back to the account name, and asks for one when there is none', async () => {
    const profile = { display_name: ' ', booking_url: 'https://venue.example/book' };

    expect((await read(profile)).brand).toMatchObject({ name: 'Account name', footerNote: null });
    expect((await read(profile, 'football', 'acc-1', '')).problem).toBe(NO_BRAND_NAME);
  });

  it.each([
    ['none chosen', {}, '#a57626'],
    ['a readable one', { secondaryColor: '#f5d000' }, '#f5d000'],
    ['one too dark to read on the picture', { secondaryColor: '#101828' }, '#FFFFFF'],
  ])('picks the picture colour with %s', async (_name, theme, colour) => {
    const { brand } = await read({ display_name: 'Venue', booking_url: 'https://venue.example/book', theme });

    expect(brand?.accentColour).toBe(colour);
  });

  it('refuses rugby posts for a venue whose website has no rugby pages', async () => {
    const profile = { display_name: 'Venue', booking_url: 'https://venue.example/book' };

    expect((await read(profile, 'rugby_union')).problem).toBe(NO_RUGBY_PAGES);
  });

  it('fails when the settings cannot be read', async () => {
    const db = filteringDb({ link_in_bio_profiles: [], accounts: [] });
    db.fail({ table: 'link_in_bio_profiles', operation: 'select' });

    await expect(readTournamentBrand(db.client as never, 'acc-1')).rejects.toBeDefined();
  });
});

describe("The Anchor's football posts", () => {
  const intro = '⚽ England vs Croatia\n📅 Thursday 17 June at 8:00 PM\nSettle in at The Anchor for the build-up, the match, and a proper pub vibe.\nBook a table if you want a spot sorted, or come along and enjoy it with us on the night.';
  const build = (platform: 'facebook' | 'instagram', placement: 'feed' | 'story') => buildTournamentContentPayload({
    brand: { name: 'The Anchor', bookingUrl: ANCHOR_LINK },
    tournament: { id: 't', houseRulesText: null, postTemplate: '⚽ {team_a} vs {team_b}\n📅 {date} at {time}' },
    fixture: { id: 'f', teamA: 'England', teamB: 'Croatia', kickOffAt: '2027-06-17T19:00:00Z', round: 'group_stage', groupName: null, bookingUrl: null },
    platform,
    placement,
    scheduledFor: new Date('2027-06-16T19:00:00Z'),
  });

  it.each([
    ['facebook', 'feed', `${intro}\nBook a table: ${ANCHOR_LINK}`],
    ['instagram', 'feed', `${intro}\nBook a table via the link in our bio.`],
    ['facebook', 'story', ''],
    ['instagram', 'story', ''],
  ] as const)('read the same for %s %s', (platform, placement, body) => {
    const payload = build(platform, placement);

    expect(payload.body).toBe(body);
    expect(payload.promptContext).toMatchObject({ ctaUrl: ANCHOR_LINK, linkInBioUrl: ANCHOR_LINK, ctaLabel: 'Book a table' });
  });

  it.each([
    ['facebook', `Book a table: ${ANCHOR_LINK}`],
    ['instagram', 'Book a table via the link in our bio.'],
  ] as const)('read the same on %s with the template the form starts with', (platform, last) => {
    const payload = buildTournamentContentPayload({
      brand: { name: 'The Anchor', bookingUrl: ANCHOR_LINK },
      tournament: { id: 't', houseRulesText: 'Home fans welcome.', postTemplate: '\u26bd {team_a} vs {team_b}\n\u{1f4c5} {date} at {time}\n\n{house_rules}\n\n{booking_url}' },
      fixture: { id: 'f', teamA: 'England', teamB: 'Croatia', kickOffAt: '2027-06-17T19:00:00Z', round: 'group_stage', groupName: null, bookingUrl: null },
      platform,
      placement: 'feed',
      scheduledFor: new Date('2027-06-16T19:00:00Z'),
    });

    expect(payload.body).toBe([
      '\u26bd England vs Croatia',
      '\u{1f4c5} Thursday 17 June at 8:00 PM',
      'Home fans welcome.',
      'Settle in at The Anchor for the build-up, the match, and a proper pub vibe.',
      'Book a table if you want a spot sorted, or come along and enjoy it with us on the night.',
      last,
    ].join('\n'));
  });
});
