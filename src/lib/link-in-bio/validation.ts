/**
 * Zod validation schemas for link-in-bio editor forms.
 * Slug validation runs on save only -- not live debounce (D-05).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Slug
// ---------------------------------------------------------------------------

export const slugSchema = z
  .string()
  .min(3, 'Slug must be at least 3 characters')
  .max(64, 'Slug must be at most 64 characters')
  .regex(
    /^[a-z0-9-]+$/,
    'Slug must be lowercase letters, numbers, and hyphens only',
  );

/**
 * Suggest a link-in-bio slug from the brand's own name ("The Crown & Anchor"
 * -> "the-crown-anchor"). Returns "" when nothing usable is left, so the
 * owner must type one rather than inheriting another venue's.
 */
export function suggestSlug(name: string | null | undefined): string {
  const slug = (name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug.length >= 3 ? slug : '';
}

// ---------------------------------------------------------------------------
// Tile types & templates (mirrors type unions for runtime validation)
// ---------------------------------------------------------------------------

const tileTypeSchema = z.enum([
  'link',
  'media',
  'embed_map',
  'embed_menu',
  'embed_social',
  'embed_events',
]);

const templateSchema = z.enum(['classic', 'grid', 'magazine', 'minimal']);

const fontSchema = z.enum(['inter', 'playfair', 'space-grotesk', 'dm-serif']);

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

export const profileSchema = z.object({
  slug: slugSchema,
  displayName: z.string().max(120).nullish(),
  bio: z.string().max(500).nullish(),
  logoUrl: z.string().max(500).nullish(),
  heroMediaId: z.string().uuid().nullish(),
  theme: z.record(z.string(), z.unknown()).optional(),
  phoneNumber: z.string().max(30).nullish(),
  whatsappNumber: z.string().max(30).nullish(),
  bookingUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  menuUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  parkingUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  directionsUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  facebookUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  instagramUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  websiteUrl: z.string().url('Must be a valid URL').nullish().or(z.literal('')),
  template: templateSchema.optional(),
  fontFamily: fontSchema.optional(),
  isPublished: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Tile
// ---------------------------------------------------------------------------

export const tileSchema = z
  .object({
    id: z.string().uuid().optional(),
    title: z.string().min(1, 'Title is required').max(100),
    subtitle: z.string().max(200).nullish(),
    ctaLabel: z.string().min(1).max(30).default('Visit'),
    ctaUrl: z.string().max(2048).default(''),
    mediaAssetId: z.string().uuid().nullish(),
    enabled: z.boolean().optional(),
    tileType: tileTypeSchema.optional(),
    embedData: z.record(z.string(), z.unknown()).nullish(),
  })
  .refine(
    (data) => {
      // ctaUrl must be a valid URL when tile type is 'link' and ctaUrl is non-empty
      if ((!data.tileType || data.tileType === 'link') && data.ctaUrl) {
        try {
          new URL(data.ctaUrl);
          return true;
        } catch {
          return false;
        }
      }
      return true;
    },
    {
      message: 'CTA URL must be a valid URL for link tiles',
      path: ['ctaUrl'],
    },
  );

// ---------------------------------------------------------------------------
// Save-time errors
// ---------------------------------------------------------------------------

/** A save was refused. The message is written for the owner and safe to show. */
export class LinkInBioInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LinkInBioInputError';
  }
}

const FIELD_LABELS: Record<string, string> = {
  slug: 'page address',
  displayName: 'display name',
  bio: 'bio',
  logoUrl: 'logo',
  heroMediaId: 'hero image',
  phoneNumber: 'phone number',
  whatsappNumber: 'WhatsApp number',
  bookingUrl: 'booking link',
  menuUrl: 'menu link',
  parkingUrl: 'parking link',
  directionsUrl: 'directions link',
  facebookUrl: 'Facebook link',
  instagramUrl: 'Instagram link',
  websiteUrl: 'website link',
  title: 'tile title',
  subtitle: 'tile subtitle',
  ctaLabel: 'button label',
  ctaUrl: 'tile link',
  mediaAssetId: 'tile image',
};

/** Throws a LinkInBioInputError naming the first field that does not pass the schema. */
export function assertValidInput(schema: z.ZodType, input: unknown): void {
  const result = schema.safeParse(input);
  if (result.success) return;
  const field = String(result.error.issues[0]?.path[0] ?? '');
  throw new LinkInBioInputError(`Check the ${FIELD_LABELS[field] ?? 'details'} and try again.`);
}
