import 'server-only';

/**
 * Counting taps and views on public link-in-bio pages. Visitors are anonymous,
 * so every value is checked, each address is limited, and nothing here ever
 * throws: at worst a tap or view goes uncounted and is logged.
 */

import { z } from 'zod';

import { consumeAuthRateLimit } from '@/lib/auth/rate-limit';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { tryCreateServiceSupabaseClient } from '@/lib/supabase/service';

import { TAP_KIND_LABELS, type TapKind } from './actions';
import { loadWebsiteEvents } from './public';
import { slugSchema } from './validation';

const MAX_LABEL_LENGTH = 120;

type LinkColumn =
  | 'phone_number' | 'whatsapp_number' | 'booking_url' | 'menu_url' | 'parking_url'
  | 'directions_url' | 'facebook_url' | 'instagram_url' | 'website_url';

type CountedProfile = { id: string; account_id: string; is_published: boolean | null } & Record<LinkColumn, string | null>;

/** The saved value a button comes from: no value, no button, no count. */
const KIND_COLUMNS: Partial<Record<TapKind, LinkColumn>> = {
  book: 'booking_url',
  call: 'phone_number',
  menu: 'menu_url',
  directions: 'directions_url',
  whatsapp: 'whatsapp_number',
  parking: 'parking_url',
  website: 'website_url',
  events_all: 'website_url',
};

const logger = createLogger('link-in-bio-tracking');
const tileIdSchema = z.string().uuid();

interface TrackingInput {
  slug: string;
  referrer: string | null;
  /** The visitor's address, from clientIpFromHeaders(). */
  ip: string;
}

/** Only the site they came from: a full address can carry personal details. */
function cleanReferrer(referrer: unknown): string | null {
  if (typeof referrer !== 'string' || !URL.canParse(referrer)) return null;
  const url = new URL(referrer);
  // 253 is the longest a real hostname can be.
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  return web && url.hostname && url.hostname.length <= 253 ? url.hostname : null;
}

/** The service client and the published page to count against, or null if this must not be counted. */
async function countablePage(slug: string, ip: string) {
  if (!slugSchema.safeParse(slug).success) return null;

  const limit = await consumeAuthRateLimit('link_in_bio_tracking', { email: '', ip });
  if (limit.status !== 'allowed') return null;

  const supabase = tryCreateServiceSupabaseClient();
  if (!supabase) throw new Error('Supabase service credentials not configured');

  const { data: profile, error } = await supabase
    .from('link_in_bio_profiles')
    .select('id, account_id, is_published, phone_number, whatsapp_number, booking_url, menu_url, parking_url, directions_url, facebook_url, instagram_url, website_url')
    .eq('slug', slug)
    .maybeSingle<CountedProfile>();
  if (error) throw error;
  if (!profile?.is_published) return null;

  return { supabase, profile: { ...profile, timezone: DEFAULT_TIMEZONE } };
}

function reportUncounted(what: 'tap' | 'view', error: unknown): void {
  logger.warn(`link-in-bio ${what} not counted`, {
    error: error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error),
  });
}

type CountingPage = NonNullable<Awaited<ReturnType<typeof countablePage>>>;

interface TapTarget {
  tileId: string | null;
  label: string | null;
}

/**
 * What was tapped, checked against what the page itself has. Labels come from
 * the fixed list or from the brand's own rows, never from the visitor. Null
 * means the page has no such link, so nothing is counted.
 */
async function tapTarget({ supabase, profile }: CountingPage, kind: TapKind, id: string | undefined): Promise<TapTarget | null> {
  const accountId = profile.account_id;
  const fixed = { tileId: null, label: TAP_KIND_LABELS[kind] };

  if (kind === 'tile') {
    // The tile must be one of this page's brand's tiles.
    const { data: tile, error } = await supabase
      .from('link_in_bio_tiles')
      .select('id, title')
      .eq('id', id as string)
      .eq('account_id', accountId)
      .maybeSingle<{ id: string; title: string | null }>();
    if (error) throw error;
    return tile ? { tileId: tile.id, label: tile.title } : null;
  }

  if (kind === 'campaign') {
    const { data: campaign, error } = await supabase
      .from('campaigns')
      .select('name')
      .eq('id', id as string)
      .eq('account_id', accountId)
      .maybeSingle<{ name: string | null }>();
    if (error) throw error;
    return campaign ? { tileId: null, label: campaign.name } : null;
  }

  if (kind === 'event') {
    const { events, failed } = await loadWebsiteEvents(accountId, profile.timezone, profile.website_url);
    // With no list to check against (the feed is down), the tap counts unnamed.
    if (failed) return { tileId: null, label: null };
    const event = events.find((item) => item.id === id);
    return event ? { tileId: null, label: event.name } : null;
  }

  if (kind === 'social') {
    if (id === 'facebook') return profile.facebook_url ? { tileId: null, label: 'Facebook' } : null;
    if (id === 'instagram') return profile.instagram_url ? { tileId: null, label: 'Instagram' } : null;
    return null;
  }

  const column = KIND_COLUMNS[kind];
  return !column || profile[column] ? fixed : null;
}

/** The column is missing until the migration that adds link labels is applied. */
function isMissingLabelColumn(error: { code?: string; message?: string }): boolean {
  return (error.code === '42703' || error.code === 'PGRST204') && Boolean(error.message?.includes('link_label'));
}

export async function recordTap({ slug, kind, id, referrer, ip }: TrackingInput & { kind: TapKind; id?: string }): Promise<void> {
  try {
    // A tile or campaign is named by its id; anything else is refused before any lookup.
    if ((kind === 'tile' || kind === 'campaign') && !tileIdSchema.safeParse(id).success) return;

    const page = await countablePage(slug, ip);
    if (!page) return;
    const target = await tapTarget(page, kind, id);
    if (!target) return;

    const row = {
      profile_id: page.profile.id,
      tile_id: target.tileId,
      click_type: kind,
      referrer: cleanReferrer(referrer),
    };
    const clicks = page.supabase.from('link_in_bio_clicks');
    let { error } = await clicks.insert({ ...row, link_label: target.label?.slice(0, MAX_LABEL_LENGTH) ?? null });
    if (error && isMissingLabelColumn(error)) {
      ({ error } = await page.supabase.from('link_in_bio_clicks').insert(row));
    }
    if (error) throw error;
  } catch (error) {
    reportUncounted('tap', error);
  }
}

export async function recordPageView({ slug, referrer, ip }: TrackingInput): Promise<void> {
  try {
    const page = await countablePage(slug, ip);
    if (!page) return;

    const { error } = await page.supabase.from('link_in_bio_page_views').insert({
      profile_id: page.profile.id,
      referrer: cleanReferrer(referrer),
    });
    if (error) throw error;
  } catch (error) {
    reportUncounted('view', error);
  }
}
