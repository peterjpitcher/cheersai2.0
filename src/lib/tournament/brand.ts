/** The brand's own name, booking link and colour, as its tournament posts use them. */

import type { SupabaseClient } from '@supabase/supabase-js';

import { OwnerError } from '@/lib/errors/owner-message';
import { contrastRatio } from '@/lib/link-in-bio/colours';
import { mustRead } from '@/lib/supabase/read';
import type { TournamentSport } from '@/types/tournament';
import { nationsContentLinks } from '../../../supabase/functions/_shared/nations-content-contract';
import { lateFinishPolicyFor } from './screening-service';

export interface TournamentBrand {
  name: string;
  bookingUrl: string;
  accentColour: string;
  /** Shown along the bottom of a match picture, or null for none. */
  footerNote: string | null;
}

export const NO_BOOKING_LINK = 'Add your booking link in Settings, under Link in bio, before creating tournament posts.';
export const NO_BRAND_NAME = 'Add your display name in Settings, under Link in bio, before creating tournament posts.';
/** Rugby posts link to pages that only exist on this website. */
export const NO_RUGBY_PAGES = 'Rugby screening posts are not set up for this venue yet. Please contact support.';

/** The accent Settings shows until the brand picks its own. */
const DEFAULT_ACCENT = '#a57626';
const PICTURE_BACKGROUND = '#0f172a';
/** The website rugby posts link to, read from the rule the sender checks them against. */
const rugbyHost = (): string => printedHost(nationsContentLinks('any', '2000-01-01').ctaUrl);

function httpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** The web address as printed on a picture. */
export function printedHost(url: string): string {
  return new URL(url).host.replace(/^www\./, '');
}

/** The brand, or why its posts cannot be made yet. Throws when a read fails. */
export async function readTournamentBrand(
  db: SupabaseClient,
  accountId: string,
  sport: TournamentSport = 'football',
): Promise<{ brand: TournamentBrand; problem: null } | { brand: null; problem: string }> {
  const [profile, account] = await Promise.all([
    mustRead(
      db.from('link_in_bio_profiles').select('display_name, booking_url, theme').eq('account_id', accountId).maybeSingle(),
      'your booking link',
    ),
    mustRead(db.from('accounts').select('display_name').eq('id', accountId).maybeSingle(), 'your venue name'),
  ]);
  const row = profile as { display_name?: string | null; booking_url?: string | null; theme?: { secondaryColor?: unknown } | null } | null;

  const booking = httpsUrl(row?.booking_url);
  if (!booking) return { brand: null, problem: NO_BOOKING_LINK };
  const name = row?.display_name?.trim() || (account as { display_name?: string | null } | null)?.display_name?.trim();
  if (!name) return { brand: null, problem: NO_BRAND_NAME };
  if (sport === 'rugby_union' && printedHost(booking.href) !== rugbyHost()) return { brand: null, problem: NO_RUGBY_PAGES };

  const chosen = row?.theme?.secondaryColor;
  const accent = typeof chosen === 'string' && /^#[0-9a-fA-F]{6}$/.test(chosen) ? chosen : DEFAULT_ACCENT;
  return {
    problem: null,
    brand: {
      name,
      bookingUrl: (row!.booking_url as string).trim(),
      // A colour too dark to read on the picture's background prints in white.
      accentColour: contrastRatio(accent, PICTURE_BACKGROUND) >= 3 ? accent : '#FFFFFF',
      footerNote: lateFinishPolicyFor(accountId) ? 'We stay open past closing on busy match nights.' : null,
    },
  };
}

export async function requireTournamentBrand(
  db: SupabaseClient,
  accountId: string,
  sport?: TournamentSport,
): Promise<TournamentBrand> {
  const { brand, problem } = await readTournamentBrand(db, accountId, sport);
  if (!brand) throw new OwnerError(problem);
  return brand;
}
