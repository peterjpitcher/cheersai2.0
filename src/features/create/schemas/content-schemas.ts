/**
 * Zod validation schemas for all 5 content types.
 *
 * Each content type extends a base schema with shared fields (title, platforms,
 * fine-tune controls). The discriminated union `contentBriefSchema` parses any
 * content type based on the `contentType` field; `contentBriefSubmissionSchema`
 * adds the checks that depend on today's date.
 *
 * Tone enum values use snake_case IDs matching D-05 curated hospitality tones.
 */

import { DateTime } from 'luxon';
import { z } from 'zod';

import { BRIEF_PROMPT_MAX_CHARS, PROOF_POINT_MAX_CHARS, PROOF_POINTS_MAX } from '@/lib/ai/limits';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { EVENT_FACT_LIMITS } from '@/lib/management-app/event-facts';
import { CREATABLE_PLATFORMS, META_PLATFORMS } from '@/lib/platforms/registry';

/** What the owner sees when an offer's dates cannot work. */
export const OFFER_DATE_MESSAGES = {
  endDatePassed: 'The offer end date has passed. Choose today or a later date.',
  startAfterEnd: 'The offer start date is after the end date. Choose a start date on or before the end date.',
} as const;

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * True when an offer's end date (YYYY-MM-DD, a London day) is before today in
 * London. Compared as London days, never UTC ones: just after midnight in
 * British Summer Time the UTC date is still yesterday's.
 */
function hasOfferEnded(endDate: unknown): boolean {
  if (!isIsoDate(endDate)) return false;
  const today = DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate();
  return today !== null && endDate < today;
}

const placementSchema = z.enum(['feed', 'story']);
/**
 * Events post to the feed AND to stories on every posting day, which is why this
 * is no longer restricted to one placement.
 *
 * The backend has always supported the pair: createScheduledBatch creates a
 * content item per slot, platform and placement, and its story-media validation
 * already special-cases a mixed batch (the story row takes only the first asset,
 * so a two-image feed post is not rejected). Promotions have been using that path
 * all along. The restriction here was the only thing keeping events out of it.
 */
const eventPlacementsSchema = z
  .array(placementSchema)
  .min(1, 'Select at least one placement')
  .max(2, 'There are only two placements')
  .default(['feed', 'story']);
const campaignPlacementsSchema = z
  .array(placementSchema)
  .min(1, 'Select at least one placement')
  .default(['feed']);

// The limits live with the fact-sheet builder, which shortens imported text to fit.
const eventFactSheetSchema = z.object({
  category: z.string().max(EVENT_FACT_LIMITS.category).optional(),
  times: z.string().max(EVENT_FACT_LIMITS.times).optional(),
  price: z.string().max(EVENT_FACT_LIMITS.price).optional(),
  booking: z.string().max(EVENT_FACT_LIMITS.booking).optional(),
  host: z.string().max(EVENT_FACT_LIMITS.host).optional(),
  highlights: z.array(z.string().max(EVENT_FACT_LIMITS.highlight)).max(EVENT_FACT_LIMITS.highlightCount).optional(),
  pastEvent: z.string().max(EVENT_FACT_LIMITS.pastEvent).optional(),
  faqs: z
    .array(z.object({ question: z.string().max(EVENT_FACT_LIMITS.question), answer: z.string().max(EVENT_FACT_LIMITS.answer) }))
    .max(EVENT_FACT_LIMITS.faqCount)
    .optional(),
});

// ---------------------------------------------------------------------------
// Base schema: fields shared by all content types
// ---------------------------------------------------------------------------

const baseContentSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200),
  prompt: z
    .string()
    .max(BRIEF_PROMPT_MAX_CHARS, `The brief is too long. Keep it under ${BRIEF_PROMPT_MAX_CHARS} characters.`)
    .default(''),
  platforms: z
    .array(z.enum(CREATABLE_PLATFORMS))
    .min(1, 'Select at least one platform'),
  // Fine-tune controls (D-04 progressive disclosure defaults)
  tone: z
    .enum([
      'friendly_warm',
      'professional',
      'playful',
      'sophisticated',
      'community_focused',
    ])
    .default('friendly_warm'),
  /**
   * True once the owner picks a tone themselves, false when the tone came from
   * an imported event's suggestion. Saved with drafts and kept when the content
   * type changes, so an import never overwrites a tone the owner chose.
   */
  toneChosen: z.boolean().optional(),
  lengthPreference: z
    .enum(['standard', 'short', 'detailed'])
    .default('standard'),
  includeHashtags: z.boolean().default(true),
  includeEmojis: z.boolean().default(true),
  ctaStyle: z
    .enum(['default', 'direct', 'urgent', 'none'])
    .default('default'),
  proofPoints: z
    .array(z.string().max(PROOF_POINT_MAX_CHARS, `Keep each proof point under ${PROOF_POINT_MAX_CHARS} characters.`))
    .max(PROOF_POINTS_MAX, `Use no more than ${PROOF_POINTS_MAX} proof points.`)
    .default([]),
  ctaLinks: z
    .object({
      facebook: z
        .string()
        .url()
        .refine((u) => /^https?:\/\//i.test(u), 'Link must start with http:// or https://')
        .optional(),
      instagram: z
        .string()
        .url()
        .refine((u) => /^https?:\/\//i.test(u), 'Link must start with http:// or https://')
        .optional(),
    })
    .partial()
    .optional(),
  // Optional custom CTA button text (e.g. "Order online"). Used for the Facebook
  // copy CTA and the link-in-bio card button.
  ctaLabel: z
    .string()
    .max(40, 'Keep the button text under 40 characters')
    .transform((value) => value.trim() || undefined)
    .optional(),
});

// ---------------------------------------------------------------------------
// Content-type-specific schemas
// ---------------------------------------------------------------------------

export const instantPostBriefSchema = baseContentSchema.extend({
  contentType: z.literal('instant_post'),
  publishMode: z.enum(['now', 'schedule']),
  // The wizard writes London time with its offset (+00:00 in GMT, +01:00 in
  // BST), so a Z-only check refuses every scheduled post. A time with no zone at
  // all is still refused.
  scheduledFor: z.string().datetime({ offset: true }).optional(),
});

export const storyBriefSchema = baseContentSchema.extend({
  contentType: z.literal('story'),
  platforms: z
    .array(z.enum(META_PLATFORMS))
    .min(1, 'Stories are Facebook/Instagram only'),
});

export const eventBriefSchema = baseContentSchema.extend({
  contentType: z.literal('event'),
  eventName: z.string().min(1, 'Event name is required').max(200),
  eventDate: z.string().date(),
  eventTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Time must be HH:MM format'),
  eventEndDate: z
    .union([z.string().date(), z.literal('')])
    .transform((v) => v || undefined)
    .optional(),
  /**
   * When the event ends (HH:MM). Optional for Facebook and Instagram; a Google
   * Business Profile event post needs it (tasks/SPEC-gbp-posting-reintroduction.md §3).
   * Pre-filled on import and editable.
   */
  eventEndTime: z
    .union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM format'), z.literal('')])
    .transform((v) => v || undefined)
    .optional(),
  venue: z.string().max(200).optional(),
  placements: eventPlacementsSchema,
  /**
   * Set on import, for Google profile event posts: which management
   * app event this is (one Google post per event), the event's Google tracked
   * link, and whether it takes bookings (BOOK or LEARN_MORE button).
   */
  managementEventId: z.string().max(100).optional(),
  googleCtaUrl: z
    .string()
    .max(2000)
    .refine((u) => /^https?:\/\//i.test(u), 'Link must start with http:// or https://')
    .optional(),
  takesBookings: z.boolean().optional(),
  /**
   * Facts the management app holds about the event, rendered into the copy
   * prompt as the only facts to use (tasks/SPEC-event-copy-engine.md B2).
   */
  facts: eventFactSheetSchema.optional(),
  /**
   * When posts may start: the day after the event before this one in the
   * events system (tasks/SPEC-next-event-only.md). Set on import.
   */
  promotionWindow: z
    .object({
      opensOn: z.string().date(),
      afterEvent: z.string().max(200),
      afterDate: z.string().date(),
      category: z.string().max(120),
    })
    .optional(),
});

export const promotionBriefSchema = baseContentSchema
  .extend({
    contentType: z.literal('promotion'),
    offerSummary: z.string().min(1, 'Describe the offer').max(500),
    couponCode: z.string().max(50).optional(),
    startDate: z
      .union([z.string().date(), z.literal('')])
      .transform((v) => v || undefined)
      .optional(),
    endDate: z.string().date(),
    placements: campaignPlacementsSchema,
  })
  .superRefine((brief, ctx) => {
    // Both are YYYY-MM-DD, so comparing the strings compares the days. Zod runs
    // this even when another field has failed, so check each is a real date.
    if (isIsoDate(brief.startDate) && isIsoDate(brief.endDate) && brief.startDate > brief.endDate) {
      ctx.addIssue({ code: 'custom', path: ['startDate'], message: OFFER_DATE_MESSAGES.startAfterEnd });
    }
  });

export const weeklyCampaignBriefSchema = baseContentSchema.extend({
  contentType: z.literal('weekly_recurring'),
  // Days to post on each week, JS getDay() convention (0=Sunday..6=Saturday).
  // Multi-select; at least one, at most seven, no duplicates.
  daysOfWeek: z
    .array(z.number().int().min(0).max(6))
    .min(1, 'Pick at least one day')
    .max(7, 'Pick at most seven days')
    .refine((days) => new Set(days).size === days.length, 'Days must be unique'),
  time: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Time must be HH:MM format'),
  // Calendar end date (YYYY-MM-DD, Europe/London). Occurrences are generated up
  // to and including this date. The occurrence-count bound (1-12) is enforced in
  // the wizard and server-side in createScheduledBatch, not here, because the
  // count depends on the current date and must stay out of the pure schema.
  endDate: z.string().date(),
  // Whether each occurrence posts to the feed or as a story (Facebook/Instagram only).
  placement: z.enum(['feed', 'story']).default('feed'),
});

// ---------------------------------------------------------------------------
// Discriminated union: parse any content brief by contentType
// ---------------------------------------------------------------------------

export const contentBriefSchema = z.discriminatedUnion('contentType', [
  instantPostBriefSchema,
  storyBriefSchema,
  eventBriefSchema,
  promotionBriefSchema,
  weeklyCampaignBriefSchema,
]);

// ---------------------------------------------------------------------------
// The brief as submitted today
// ---------------------------------------------------------------------------

/**
 * contentBriefSchema plus the checks that depend on today's date, which is read
 * each time a brief is parsed. The create wizard's form and the server actions
 * that accept a brief (createDraft, createScheduledBatch) all use this, so a
 * form left open past an offer's end date cannot slip through. contentBriefSchema
 * stays free of today's date for stored briefs and tests.
 */
export const contentBriefSubmissionSchema = contentBriefSchema.superRefine((brief, ctx) => {
  if (brief.contentType === 'promotion' && hasOfferEnded(brief.endDate)) {
    ctx.addIssue({ code: 'custom', path: ['endDate'], message: OFFER_DATE_MESSAGES.endDatePassed });
  }
});

// ---------------------------------------------------------------------------
// Inferred TypeScript types
// ---------------------------------------------------------------------------

export type ContentBrief = z.infer<typeof contentBriefSchema>;
export type ContentBriefInput = z.input<typeof contentBriefSchema>;
export type InstantPostBrief = z.infer<typeof instantPostBriefSchema>;
export type StoryBrief = z.infer<typeof storyBriefSchema>;
export type EventBrief = z.infer<typeof eventBriefSchema>;
export type PromotionBrief = z.infer<typeof promotionBriefSchema>;
export type WeeklyCampaignBrief = z.infer<typeof weeklyCampaignBriefSchema>;
