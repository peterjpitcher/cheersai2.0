import { PRIMARY_ACTIONS } from "@/lib/link-in-bio/actions";
import { PHONE_HELP, toInternationalPhone } from "@/lib/link-in-bio/phone";
import { z } from "zod";

export const brandProfileFormSchema = z.object({
  toneFormal: z.number().min(0).max(1),
  tonePlayful: z.number().min(0).max(1),
  keyPhrases: z.array(z.string()).max(10, "Use 10 or fewer key phrases."),
  bannedTopics: z.array(z.string()).max(10, "Use 10 or fewer topics."),
  bannedPhrases: z.array(z.string()).max(20, "Use 20 or fewer banned phrases."),
  defaultHashtags: z.array(z.string()).max(15, "Use 15 or fewer default hashtags."),
  defaultEmojis: z.array(z.string()).max(10, "Use 10 or fewer default emojis."),
  instagramSignature: z.string().optional(),
  facebookSignature: z.string().optional(),
  // Blank means "a pub": the AI keeps its default pub house style. Limits match the
  // brand_profile length checks.
  businessType: z.string().trim().max(60, "Use 60 characters or fewer.").optional(),
  businessDescription: z.string().trim().max(400, "Use 400 characters or fewer.").optional(),
});

export type BrandProfileFormValues = z.infer<typeof brandProfileFormSchema>;

const HEX_COLOUR = /^#[0-9A-Fa-f]{6}$/;
const BANNER_POSITION_ENUM = z.enum(["top", "bottom", "left", "right"]);

export const postingDefaultsFormSchema = z.object({
  timezone: z.string(),
  facebookLocationId: z.string().optional(),
  instagramLocationId: z.string().optional(),
  defaultPostingTime: z.string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be HH:mm format")
    .optional()
    .nullable(),
  venueLocation: z.string()
    .trim()
    .max(100)
    .refine(
      (value) => value === "" || /^[\p{L}\p{N}\s,.\-']+$/u.test(value),
      "Only letters, numbers, spaces, commas, full stops, hyphens, and apostrophes",
    )
    .optional()
    .nullable(),
  // Pre-filled as the venue on new event posts; blank means no default. The limit matches
  // the event brief's venue field and the posting_defaults length check.
  defaultEventVenue: z.string()
    .trim()
    .max(200, "Use 200 characters or fewer.")
    .optional()
    .nullable(),
  venueLatitude: z.string()
    .trim()
    .optional()
    .nullable(),
  venueLongitude: z.string()
    .trim()
    .optional()
    .nullable(),
  notifications: z.object({
    emailFailures: z.boolean(),
    emailTokenExpiring: z.boolean(),
  }),
  bannerDefaults: z.object({
    bannersEnabled: z.boolean(),
    bannerPosition: BANNER_POSITION_ENUM,
    bannerBg: z.string().regex(HEX_COLOUR, "Enter a HEX colour e.g. #005131"),
    bannerTextColour: z.string().regex(HEX_COLOUR, "Enter a HEX colour e.g. #ffffff"),
  }),
}).superRefine((value, ctx) => {
  validateCoordinateField(ctx, value.venueLatitude, "venueLatitude", 49, 61, "UK latitude");
  validateCoordinateField(ctx, value.venueLongitude, "venueLongitude", -9, 2, "UK longitude");

  const hasLatitude = Boolean(value.venueLatitude?.trim());
  const hasLongitude = Boolean(value.venueLongitude?.trim());
  if (hasLatitude !== hasLongitude) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: hasLatitude ? ["venueLongitude"] : ["venueLatitude"],
      message: "Enter both latitude and longitude for Meta Ads targeting.",
    });
  }
});

export type PostingDefaultsFormValues = z.infer<typeof postingDefaultsFormSchema>;

function validateCoordinateField(
  ctx: z.RefinementCtx,
  value: string | null | undefined,
  path: "venueLatitude" | "venueLongitude",
  min: number,
  max: number,
  label: string,
) {
  const trimmed = value?.trim();
  if (!trimmed) return;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [path],
      message: `${label} must be a number between ${min} and ${max}.`,
    });
  }
}

export const managementConnectionFormSchema = z.object({
  baseUrl: z.string().trim().url("Enter a valid base URL"),
  apiKey: z
    .union([z.literal(""), z.string().trim().min(1, "Enter an API key")])
    .transform((value) => (value ? value : undefined))
    .optional(),
  enabled: z.boolean().default(true),
});

export type ManagementConnectionFormValues = z.infer<typeof managementConnectionFormSchema>;

const slugPattern = /^[a-z0-9-]+$/;

const optionalUrlField = z
  .union([z.literal(""), z.string().trim().url("Enter a valid URL")])
  .transform((value) => (value ? value : undefined))
  .optional();

const optionalPhoneField = z
  .string()
  .trim()
  .refine(
    (value) => !value || (/^[0-9+()\-\s]+$/.test(value) && toInternationalPhone(value) !== null),
    PHONE_HELP,
  )
  .transform((value) => (value ? value : undefined))
  .optional();

const optionalColourField = z
  .union([
    z.literal(""),
    z.string().trim().regex(/^#([0-9a-fA-F]{6})$/, "Enter a HEX colour e.g. #005131"),
  ])
  .transform((value) => (value ? value.toLowerCase() : undefined))
  .optional();

const optionalMediaReferenceField = z
  .union([z.string().trim().max(500), z.literal("")])
  .transform((value) => (value ? value : undefined))
  .optional();

export const linkInBioProfileFormSchema = z.object({
  slug: z
    .string()
    .min(3, "Enter at least 3 characters")
    .max(64, "Keep the web address ending under 64 characters")
    .regex(slugPattern, "Use lowercase letters, numbers, and hyphens"),
  displayName: z.union([z.string().trim().max(120), z.literal("")]).transform((value) => (value ? value : undefined)).optional(),
  bio: z.union([z.string().trim().max(280), z.literal("")]).transform((value) => (value ? value : undefined)).optional(),
  logoUrl: optionalMediaReferenceField,
  heroMediaId: z.union([z.string(), z.literal("")]).transform((value) => (value ? value : undefined)).optional(),
  theme: z
    .object({
      primaryColor: optionalColourField,
      secondaryColor: optionalColourField,
      quickActionLayout: z.enum(["single", "double"]).default("double"),
      primaryAction: z.enum(PRIMARY_ACTIONS).optional(),
    })
    .default({ quickActionLayout: "double" }),
  template: z.enum(["classic", "grid", "magazine", "minimal"]).optional(),
  fontFamily: z.enum(["inter", "playfair", "space-grotesk", "dm-serif"]).optional(),
  phoneNumber: optionalPhoneField,
  whatsappNumber: optionalPhoneField,
  bookingUrl: optionalUrlField,
  menuUrl: optionalUrlField,
  parkingUrl: optionalUrlField,
  directionsUrl: optionalUrlField,
  facebookUrl: optionalUrlField,
  instagramUrl: optionalUrlField,
  websiteUrl: optionalUrlField,
});

export type LinkInBioProfileFormValues = z.infer<typeof linkInBioProfileFormSchema>;

export const linkInBioTileFormSchema = z.object({
  id: z
    .union([z.string().uuid(), z.literal("")])
    .transform((value) => (value ? value : undefined))
    .optional(),
  title: z.string().trim().min(1, "Add a title").max(80, "Keep titles under 80 characters"),
  subtitle: z
    .union([z.string().trim().max(140), z.literal("")])
    .transform((value) => (value ? value : undefined))
    .optional(),
  ctaLabel: z.string().trim().min(1, "Add a CTA label").max(30, "Keep CTA labels concise"),
  ctaUrl: z.string().trim().url("Enter a valid URL"),
  mediaAssetId: z.union([z.string(), z.literal("")]).transform((value) => (value ? value : undefined)).optional(),
  enabled: z.boolean().default(true),
});

export type LinkInBioTileFormValues = z.infer<typeof linkInBioTileFormSchema>;

export const linkInBioTileReorderSchema = z.object({
  tileIds: z.array(z.string().uuid()),
});

export type LinkInBioTileReorderValues = z.infer<typeof linkInBioTileReorderSchema>;
