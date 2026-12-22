/**
 * Whether a brand is a hospitality venue, from brand_profile.business_type
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 1). Pub wording,
 * pillars and checks apply only when it is.
 *
 * A leaf module (its only import is the sign-up form), so prompts, pillars,
 * rules and tidying can all use it without a cycle.
 */

import { VENUE_TYPES } from '@/lib/signup/venue-form';

/** What sign-up stores, including the "hospitality venue" of its "Other" choice. */
const SIGNUP_VENUE_TYPES = new Set<string>(VENUE_TYPES.map((type) => type.stored));

/**
 * Words that mark a type typed by hand in Settings as hospitality. Matched as
 * whole words only, so "public relations" is not a pub. Plurals are left out on
 * purpose: "software for pubs" describes a supplier, not a pub.
 */
const HOSPITALITY_WORDS = new Set([
  'pub',
  'gastropub',
  'bar',
  'restaurant',
  'bistro',
  'cafe',
  'café',
  'hotel',
  'inn',
  'tavern',
  'brewery',
  'taproom',
  'hospitality',
]);

/**
 * Unset or blank means hospitality: every brand was a pub before the field
 * existed, and the first one is still stored that way. Anything that is neither a
 * sign-up venue type nor contains a hospitality word is a general business.
 */
export function isHospitalityBusiness(businessType: string | null | undefined): boolean {
  // NFC so an é typed as two characters still matches.
  const type = businessType?.normalize('NFC').trim().toLowerCase();
  if (!type) return true;
  if (SIGNUP_VENUE_TYPES.has(type)) return true;
  return type.split(/[^\p{L}\p{N}]+/u).some((word) => HOSPITALITY_WORDS.has(word));
}
