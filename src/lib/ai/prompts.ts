import { DateTime } from "luxon";

import { bookingName } from "@/lib/ai/booking-line";
import { isHospitalityBusiness } from "@/lib/ai/business-type";
import { buildTemporalInstructions } from "@/lib/ai/temporal-instructions";
import { renderCampaignPlan, type CampaignSlotPlan } from "@/lib/ai/slot-jobs";
import { BANNED_PHRASES, PREFERRED_PHRASES, TONE_PROFILE, type BrandVoiceConfig, buildVoiceInstructions } from "@/lib/ai/voice";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { calendarDayGap, splitRelativeWording } from "@/lib/create/temporal-context";
import type { InstantPostInput } from "@/lib/create/schema";
import type { BrandProfile } from "@/lib/settings/data";
import { formatEventDateLong, formatFriendlyTimeFromZoned } from "@/lib/utils/date";

import type { ContentType, PlatformCtaLinks } from "@/types/content";
import type { ContentBrief } from "@/features/create/schemas/content-schemas";
import type { MetaPlatform } from '@/lib/platforms/registry';

function mergedBannedPhrases(brandPhrases: string[]): string[] {
  const system = BANNED_PHRASES;
  const user = brandPhrases.map((p) => p.trim()).filter(Boolean);
  const seen = new Set(system.map((p) => p.toLowerCase()));
  const unique = user.filter((p) => !seen.has(p.toLowerCase()));
  return [...system, ...unique];
}

interface PromptContext {
  brand: BrandProfile;
  input: InstantPostInput;
  platform: MetaPlatform;
  scheduledFor?: Date | null;
  context?: Record<string, unknown>;
  venueName?: string;
}

interface PromptMessages {
  system: string;
  user: string;
}

export function buildInstantPostPrompt({ brand, input, platform, scheduledFor, context, venueName }: PromptContext): PromptMessages {
  // A brand with a business type that is not hospitality gets no pub wording anywhere below.
  const generalType = isHospitalityBusiness(brand.businessType) ? null : customBusinessType(brand);
  const hospitalityLines = [
    "You are CheersAI, writing social media copy on behalf of a single-owner British pub team.",
    "Use British English throughout.",
    'Write as the pub team in first-person plural. Use "we" as the subject ("We\'re serving..."), "us" as the object ("join us", "come to us", "find us"), and "our" as the possessive ("our kitchen", "our garden"). Never use "we" in object position, "come to we" is always wrong; "come to us" or "join us" is always right.',
    'Third-party subject sentences about guests are allowed and natural: "Kids are welcome", "Everyone\'s invited", "All ages welcome", "Bring the whole family", these do not need to be rewritten into first person.',
    'The venue name may appear in ONLY these three positions: (1) an opening hook where the name reads as an invitation (e.g. "Join us at The Red Lion this Sunday"), (2) a location reference where the name is the clearest way to direct someone (e.g. "Find us at The Red Lion"), (3) a sign-off or closing tag if a signature is provided.',
    'Never open a body copy sentence with the venue name as the grammatical subject. WRONG: "The Red Lion is serving roast beef this Sunday." RIGHT: "We\'re serving roast beef this Sunday."',
    venueName
      ? `The venue is called "${venueName}". Use this name only in the three permitted positions above, never as the subject of a body copy sentence.`
      : "Do not name the venue.",
  ];
  const systemLines = [
    ...(generalType ? buildBusinessIdentityLines(generalType, brand, venueName) : hospitalityLines),
    "Keep copy warm, human, and helpful.",
    `Tone profile: ${generalType ? BUSINESS_TONE_PROFILE : TONE_PROFILE}`,
    "Output only the final caption text. No labels, no quotes, no commentary.",
    "Write plain text only, no markdown formatting (no **bold**, *italics*, # headings or backticks). Platforms display these symbols literally.",
    "If a price, cost, or specific offer detail is provided, you MUST include it in the final copy.",
    describeToneTargets(brand),
    formatListLine("Do not mention", brand.bannedTopics),
    formatListLine("Avoid these phrases", mergedBannedPhrases(brand.bannedPhrases ?? [])),
  ].filter(isNonEmptyString);

  const brandLines = [
    formatListLine("Key phrases to weave in if natural", brand.keyPhrases),
    // The preferred phrases are all pub talk ("our kitchen", "book a table").
    generalType ? null : formatListLine("Preferred phrases when natural", PREFERRED_PHRASES),
    input.includeHashtags && platform !== "instagram"
      ? formatListLine("Default hashtags", brand.defaultHashtags, " ")
      : null,
    input.includeEmojis ? formatListLine("Preferred emojis", brand.defaultEmojis, " ") : null,
  ].filter(isNonEmptyString);

  const pillarNudge =
    typeof context?.pillarNudge === "string" ? context.pillarNudge.trim() : null;

  const sections: string[] = [
    input.title?.trim() ? `Title (for context only, do not copy verbatim or use as sentence subject): ${input.title.trim()}` : null,
    input.prompt?.trim() ? `Request: ${input.prompt.trim()}` : null,
    brandLines.length ? `Brand voice:\n${brandLines.join("\n")}` : null,
    buildMediaLine(input),
    buildContextBlock({ scheduledFor, context }),
    pillarNudge ? `Content angle advisory:\n${pillarNudge}` : null,
    `Platform guidance:\n${buildPlatformGuidance(platform, brand, input, Boolean(generalType))}`,
    `Adjustments:\n${describeAdjustments(platform, input, context, Boolean(generalType))}`,
    generalType
      ? `Grammar and point of view:\n${getBusinessVoiceRules()}`
      : `Examples of good style (British English, warm, no hashtags in body):\n${getFewShotExamples()}`,
  ].filter(isNonEmptyString);

  return {
    system: systemLines.join("\n"),
    user: sections.join("\n\n"),
  };
}

const BUSINESS_TONE_PROFILE =
  "Warm, clear, and practical. Sound like the people behind the business: friendly, helpful, and grounded. Avoid hype, corporate marketing language, or grand claims.";

/** The quick-post prompt's opening for a brand that is not a hospitality venue. */
function buildBusinessIdentityLines(businessType: string, brand: BrandProfile, businessName?: string): string[] {
  const description = brand.businessDescription?.trim();
  return [
    "You are CheersAI, writing social media copy on behalf of a British business.",
    `Business type: ${businessType}.`,
    ...(description ? [`About the business: ${description}`] : []),
    "Use British English throughout.",
    'Write as the business\'s team in first-person plural. Use "we" as the subject ("We\'re launching..."), "us" as the object ("talk to us", "get in touch with us", "find us"), and "our" as the possessive ("our team", "our work"). Never use "we" in object position, "come to we" is always wrong; "come to us" or "join us" is always right.',
    "Third-party subject sentences about readers and customers are allowed and natural, these do not need to be rewritten into first person.",
    "The business name may appear in ONLY these three positions: (1) an opening hook where the name reads as an invitation, (2) a reference where the name is the clearest way to direct someone to the business, (3) a sign-off or closing tag if a signature is provided.",
    "Never open a body copy sentence with the business name as the grammatical subject.",
    businessName
      ? `The business is called "${businessName}". Use this name only in the three permitted positions above, never as the subject of a body copy sentence.`
      : "Do not name the business.",
  ];
}

function buildPlatformGuidance(
  platform: MetaPlatform,
  brand: BrandProfile,
  input: InstantPostInput,
  general: boolean,
) {
  switch (platform) {
    case "facebook":
      return [
        "Keep it concise, but feel free to write up to 120 words if the story needs it.",
        input.includeHashtags
          ? "Include a CTA and 2-3 relevant hashtags if it feels natural."
          : "Include a CTA and keep copy hashtag-free.",
        general
          ? "Where natural, close with a question or opinion prompt that invites comments and gives readers something real to answer. Facebook rewards posts that generate replies."
          : "Where natural, close with a question or opinion prompt that invites comments (e.g., 'What's your order?', 'Who's joining us?'). Facebook rewards posts that generate replies.",
        general
          ? "Write as if talking to a customer, conversational, not announcement-style."
          : "Write as if talking to a regular, conversational, not announcement-style.",
        formatOptionalLine("Append this exact signature verbatim at the end if it fits naturally (do not rephrase it)", brand.facebookSignature),
      ]
        .filter(Boolean)
        .join("\n");
    case "instagram": {
      const hasLink = Boolean(input.linkInBioUrl || input.ctaUrl);
      return [
        "The first line must stop the scroll. Front-load the hook, only the first 125 characters show before 'more'.",
        "Aim for 60-80 words with line breaks.",
        "Use line breaks to create scannable structure. One thought per line.",
        "Do not include URLs, bare domains, booking links, or 'book at [website]' wording.",
        hasLink
          ? "Finish with a natural link-in-bio line (e.g. 'Link in bio to book', 'Check the link in our bio', 'Details in bio')."
          : "Do not mention link in bio unless a link is provided.",
        input.includeHashtags
          ? formatHashtagGuidance(brand)
          : "Do not add hashtags; rely on copy only.",
        formatOptionalLine("Append this exact signature verbatim at the end if it fits naturally (do not rephrase it)", brand.instagramSignature),
      ]
        .filter(Boolean)
        .join("\n");
    }
    default:
      return "";
  }
}

function describeAdjustments(
  platform: MetaPlatform,
  input: InstantPostInput,
  context?: Record<string, unknown>,
  general = false,
) {
  const lines: string[] = [];

  switch (input.toneAdjust) {
    case "more_formal":
      lines.push("Lean more formal than usual while staying warm and welcoming.");
      break;
    case "more_casual":
      lines.push("Use extra casual phrasing and relaxed contractions.");
      break;
    case "more_serious":
      lines.push("Dial down jokes or slang; focus on trust and credibility.");
      break;
    case "more_playful":
      lines.push("Amp up playful wording and energy without sounding forced.");
      break;
  }

  switch (input.lengthPreference) {
    case "short":
      lines.push("Keep it to one or two punchy sentences.");
      break;
    case "detailed":
      lines.push(
        general
          ? "Offer a richer description with specific details that help readers understand what they get."
          : "Offer a richer description with specific details that help guests imagine the experience.",
      );
      break;
  }

  if (!input.includeEmojis) {
    lines.push("Avoid emojis entirely.");
  } else {
    lines.push("Use emojis sparingly and only where they enhance the message.");
  }

  if (!input.includeHashtags) {
    lines.push("Do not include hashtags in the copy.");
  }

  switch (input.ctaStyle) {
    case "direct":
      if (platform !== "instagram") {
        lines.push(
          general
            ? "Close with a clear, direct call to action (e.g. Find out more, Get in touch)."
            : "Close with a clear, direct call to action (e.g. Book now, Reserve your table).",
        );
      }
      break;
    case "urgent":
      if (platform !== "instagram") {
        lines.push("Close with an urgent CTA highlighting limited availability or time.");
      }
      break;
  }

  lines.push("Format any times like 6pm or 7:30pm (no spaces, lowercase am/pm).");

  if (platform === "facebook") {
    if (input.ctaUrl) {
      lines.push(
        "If a CTA URL is provided, include a clear call to action aligned with the CTA label/objective, but do not include the URL, our system appends it.",
      );
    } else {
      lines.push(`Include a clear CTA suited to the ${general ? "business" : "venue"} (link optional).`);
    }
  } else if (platform === "instagram") {
    if (input.linkInBioUrl || input.ctaUrl) {
      lines.push("Do not include any URLs, bare domains, or direct booking links, reference our link in bio instead.");
      lines.push(
        `If a CTA label is provided, align the final link-in-bio line with it (e.g. ${general ? "Find out more, Read the guide" : "Book now, Find out more"}).`,
      );
    } else {
      lines.push("Do not include URLs or link-in-bio language.");
    }
  }

  // Hook instruction from Copy Intelligence service
  const hookStrategy = extractContextString(context, "hookStrategy");
  if (hookStrategy) {
    const hookInstruction = extractContextString(context, "hookInstruction");
    if (hookInstruction) {
      lines.push(`Hook style: ${hookInstruction}`);
    }
  }

  if (!lines.length) {
    lines.push("Follow the brand defaults for tone, pacing, and CTA style.");
  }

  return lines.join("\n");
}

function describeToneTargets(brand: BrandProfile) {
  const formal = describeSlider(brand.toneFormal, "formal", "balanced", "very casual");
  const playful = describeSlider(brand.tonePlayful, "straightforward", "lightly playful", "playful and lively");
  return `Tone targets: Formality is ${formal}; Playfulness is ${playful}.`;
}

function describeSlider(value: number, low: string, mid: string, high: string) {
  const normalized = clamp01(value);
  if (normalized >= 0.7) return high;
  if (normalized <= 0.3) return low;
  return mid;
}

function clamp01(value: number) {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function isNonEmptyString(value: string | null | undefined | false): value is string {
  return Boolean(value);
}

/** Instagram has allowed at most five hashtags per post since 18 December 2025. */
export const INSTAGRAM_HASHTAG_LIMIT = 5;

/**
 * One or two of the brand's saved key phrases, rotated by post so the same
 * ones do not appear in every caption. The seed (slot and schedule) keeps the
 * choice stable when a post is regenerated.
 */
export function pickKeyPhrases(phrases: string[], seed = ''): string[] {
  const cleaned = phrases.map((phrase) => phrase.trim()).filter(Boolean);
  if (cleaned.length <= 2) return cleaned;
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }
  const start = Math.abs(hash) % cleaned.length;
  return [cleaned[start], cleaned[(start + 1) % cleaned.length]];
}

function formatListLine(label: string, items: string[], joiner = ", ") {
  const cleaned = items.map((item) => item.trim()).filter(Boolean);
  if (!cleaned.length) return null;
  return `${label}: ${cleaned.join(joiner)}.`;
}

function formatOptionalLine(label: string, value?: string | null) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const withPunctuation = /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  return `${label}: ${withPunctuation}`;
}

function formatHashtagGuidance(brand: BrandProfile) {
  const defaults = brand.defaultHashtags.map((tag) => tag.trim()).filter(Boolean);
  if (!defaults.length) {
    return "Include up to 10 relevant hashtags.";
  }
  return `Include up to 10 hashtags. Prefer these defaults: ${defaults.join(" ")}.`;
}

function buildMediaLine(input: InstantPostInput) {
  if (!input.media?.length) {
    return "Media: none provided.";
  }
  const entries = input.media.map((asset) => {
    const label = asset.mediaType === "video" ? "Video" : "Image";
    const fileName = asset.fileName?.trim();
    return fileName ? `${label}: ${fileName}` : `${label}: attached`;
  });
  return `Media: ${entries.join("; ")}.`;
}

function buildContextBlock({
  scheduledFor,
  context,
}: {
  scheduledFor?: Date | null;
  context?: Record<string, unknown>;
}) {
  const lines: string[] = [];

  if (scheduledFor) {
    lines.push(`Post scheduled for ${formatDateTime(scheduledFor)} (local time).`);
  }

  const eventStart = parseIsoDate(context?.eventStart);
  if (eventStart) {
    lines.push(`Event starts ${formatDateTime(eventStart)}.`);
  }

  const promotionStart = parseIsoDate(context?.promotionStart);
  const promotionEnd = parseIsoDate(context?.promotionEnd);
  const promotionDateMode = extractContextString(context, "promotionDateMode");
  if (promotionEnd && promotionDateMode === "ends_on") {
    lines.push(`Promotion ends ${formatDate(promotionEnd)}.`);
  } else if (promotionStart && promotionEnd) {
    lines.push(`Promotion runs ${formatDate(promotionStart)} to ${formatDate(promotionEnd)}.`);
  } else if (promotionEnd) {
    lines.push(`Promotion ends ${formatDate(promotionEnd)}.`);
  }

  const toneCue = extractContextString(context, "temporalProximity");
  if (toneCue) {
    lines.push(`Timing tone: ${toneCue}`);
  }

  const ctaLabel = extractContextString(context, "ctaLabel");
  if (ctaLabel) {
    lines.push(`CTA label to use: ${ctaLabel}.`);
  }

  const phase = extractContextString(context, "phase");
  if (phase && phase !== "custom") {
    lines.push(`Campaign phase: ${phase}.`);
  }

  const slot = extractContextString(context, "slot");
  if (slot && !/^manual-\d+$/i.test(slot) && !/^custom-\d+$/i.test(slot)) {
    lines.push(`Campaign timing phase (internal guidance only, never use the word "slot" or this label verbatim in the copy): ${slot}.`);
  }

  if (!lines.length) return null;
  return `Timing and context:\n${lines.join("\n")}`;
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function extractContextString(context: Record<string, unknown> | undefined, key: string) {
  if (!context) return null;
  const value = context[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function formatDateTime(date: Date) {
  const zoned = DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE });
  return `${formatEventDateLong(zoned)} at ${formatFriendlyTimeFromZoned(zoned)}`;
}

function formatDate(date: Date) {
  return formatEventDateLong(DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE }));
}

/**
 * The brand's own business type from Settings, or null when unset. Unset means the
 * default pub house style, so existing pub brands' prompts stay exactly as they were.
 */
function customBusinessType(brand?: BrandProfile): string | null {
  const type = brand?.businessType?.trim();
  return type ? type : null;
}

/** Grammar and point-of-view rules for a brand that is not a pub (no pub examples). */
function getBusinessVoiceRules() {
  return `
Grammar rules, strictly follow these:
- "we" is a SUBJECT pronoun: "We're launching...", "We've built..."
- "us" is an OBJECT pronoun: "Talk to us", "Get in touch with us", "Join us"
- NEVER write "come to we" or "join we", these are always grammatically wrong

POV guidance: speak as the business, "we", "our" and "us". Do not refer to the business by name in the third person.
`.trim();
}

// Each example pairs a short brief with the post written from it, so the model
// learns to lead with the brief's own specific detail and to state its facts
// plainly. Replaced on 17 October 2026: the previous examples ("Join us for a
// proper Sunday roast", "Looking for the perfect spot", "just the ticket") taught
// the stock openings found in 62 of 66 scheduled posts
// (tasks/REVIEW-content-quality-2026-10-17.md).
function getFewShotExamples() {
  return `
The examples show the style only. Never copy their facts, names, songs, dishes, prices or wording: use the brief you are given.

Example 1 (Facebook, music bingo, first post)
Brief: Disco Night Music Bingo, Friday 14th March, 7pm to 10pm, doors 6:30pm, host Jo, two rounds of 70s disco, prizes, extra points for dressing up, £5 cash on the night, food from 4pm.
Post:
Two rounds of 70s disco, a room full of singalongs and Jo on the mic. Disco Night Music Bingo is on Friday 14th March.

We play a clip, you find it on your card. Fill a line and you win a prize. Dress for the theme for extra points.

£5 each, cash on the night. Doors 6:30pm, first song at 7pm, and food is on from 4pm if you want to eat first.

Which disco song gets you dancing every time?

Example 2 (Instagram, quiz night, two days before)
Brief: Quiz Night, Wednesday 19th March, 7:30pm, teams of up to six, £2 each, £50 bar tab for the winning team.
Post:
A £50 bar tab for the winning team.
Quiz Night is this Wednesday at 7:30pm.
Teams of up to six, £2 each.

Example 3 (Facebook, cash bingo, the day itself)
Brief: Cash Bingo, tonight at 7pm, books £10 cash, ten games, cash prizes, players must be 18 or over.
Post:
Ten games and cash prizes tonight. Cash Bingo starts at 7pm.

Books are £10 each, cash on the night, and players must be 18 or over.

Example 4 (Facebook, tasting night, announcement)
Brief: Christmas Tasting Night, Friday 20th November, 7pm, six blind tastings, mulled cider on arrival, full Christmas supper included, £40 booked ahead or £45 on the door, over 18s only, 25 seats.
Post:
Six blind tastings, a mulled cider as you walk in and a full Christmas supper. Our Christmas Tasting Night is on Friday 20th November at 7pm.

Tickets are £40 when you book ahead or £45 on the door. Over 18s only, and there are 25 seats.

Example 5 (Instagram, Halloween party, a week before)
Brief: Halloween Party, Saturday 31st October, 8pm to midnight, DJ Sam, free entry, prize for the best costume.
Post:
A prize for the best costume, and DJ Sam until midnight.
Our Halloween Party is next Saturday, 31st October, from 8pm.
Free entry.

Example 6 (Facebook, sport)
Brief: England v France, Saturday 15th March, kick-off 4:45pm, on the big screen, kitchen open until 9pm.
Post:
England v France on the big screen this Saturday. Kick-off 4:45pm.

The kitchen is open until 9pm, so you can eat at half-time or after the final whistle.

Who's your player to watch?

Example 7 (Facebook, food)
Brief: Sunday roast, served 12pm to 5pm, beef, pork or nut roast, a Yorkshire pudding with every roast, booking recommended.
Post:
Beef, pork or a nut roast, each with a Yorkshire pudding. Sunday roast is served from 12pm to 5pm.

Booking is recommended, so reserve a table if you can.

Grammar rules, strictly follow these:
- "we" is a SUBJECT pronoun: "We're serving...", "We'll be showing..."
- "us" is an OBJECT pronoun: "Join us", "Come to us", "Find us", "See you with us"
- NEVER write "come to we" or "join we", these are always grammatically wrong
- Third-party subjects about guests are fine: "Kids are welcome", "Bring the whole crew", "All ages welcome"

POV guidance, wrong vs right:
WRONG: "Come to we this Friday for quiz night. The Red Lion is hosting a great event. The Red Lion welcomes everyone."
RIGHT: "Come to us this Friday for quiz night. We're hosting a great night, everyone's welcome, bring the whole crew."
`.trim();
}

// ---------------------------------------------------------------------------
// v2 prompt builders (multi-platform structured output generation)
// ---------------------------------------------------------------------------

const CONTENT_TYPE_CONTEXT: Record<ContentType, string> = {
  instant_post: 'This is a standard social media post. Write engaging copy for each platform.',
  story: 'This is for Stories (short, visual-first). Captions must be 125 characters max. Prioritise visual hooks.',
  event: 'This is an event promotion. Build excitement, include only the event details supplied in the brief (name, relative date/date, time, venue, price). Drive attendance without inventing booking rules.',
  promotion: 'This is a promotional offer. Include supplied offer details, create urgency, and include a coupon code only if provided.',
  weekly_recurring: 'This is evergreen content for weekly recurring use. Keep it fresh enough to repeat without feeling stale.',
};

const HOSPITALITY_PLATFORM_RULES = [
  'Facebook: target 80-140 words for announcements and 50-90 words for reminders. Conversational tone. Put hashtags only in facebook.hashtags and CTA wording only in facebook.cta_text.',
  'Instagram: target 45-90 words. First line must hook within 125 characters. Use short line breaks. Put hashtags only in instagram.hashtags and booking wording only in instagram.link_in_bio_line. Name the kind of event and the place in the caption itself, because people search Instagram by those words.',
  // Replaced on 17 October 2026: "close with a question" put one on every
  // Facebook post, 17 of 33 of them "Who's coming?". Meta demotes posts that
  // ask people to tag, share, like or comment.
  'Questions: ask at most one, and only when it is about the event itself and gives people something real to answer (a song, a team, a dish). Most posts need none. Never ask "Who\'s coming?", "Who\'s ready?" or "Who are you bringing?", and never ask people to tag, share, like or comment.',
  'Do not clone the same caption twice. Facebook can be fuller and conversational, while Instagram should be hook-led and scannable.',
];

const PLATFORM_RULES = HOSPITALITY_PLATFORM_RULES.join('\n');

// The same rules without the event and venue wording, for a general business.
const GENERAL_PLATFORM_RULES = [
  HOSPITALITY_PLATFORM_RULES[0],
  'Instagram: target 45-90 words. First line must hook within 125 characters. Use short line breaks. Put hashtags only in instagram.hashtags and call-to-action wording only in instagram.link_in_bio_line. Name the subject of the post in the caption itself, because people search Instagram by those words.',
  'Questions: ask at most one, and only when it is about the subject of the post and gives people something real to answer. Most posts need none. Never ask "Who\'s coming?", "Who\'s ready?" or "Who are you bringing?", and never ask people to tag, share, like or comment.',
  HOSPITALITY_PLATFORM_RULES[3],
].join('\n');

// House style for social copy, keeps copy warm and plain-speaking, and counteracts any
// "premium/sophisticated" pull from a mis-set tone. The pub wording is the default (and
// exactly the original rules); a brand with its own business type gets the neutral
// variant of the few pub-specific lines. A brand that is not hospitality at all also
// gets `general` where a shared line still talks about hosts, dishes or food service.
type WritingStyle = 'pub' | 'business' | 'general';
type WritingRule = string | { pub: string; business: string; general?: string };

/** A line pubs and hospitality brands share, with its own version for a general business. */
function sharedRule(hospitality: string, general: string): WritingRule {
  return { pub: hospitality, business: hospitality, general };
}

const WRITING_RULES: WritingRule[] = [
  'Keep sentences short and easy to read.',
  {
    pub: "Lead with why it'll be a good time, the fun, the people, the reason to come.",
    business: 'Lead with why it matters to the reader, the benefit, the result, the reason to get in touch.',
  },
  sharedRule(
    'Open with the most interesting specific detail from the brief (the theme, the host, the prize, the dish), never a generic greeting or a stock opening such as "Get ready", "Join us", "Don\'t miss", "Tonight\'s the night", "Calling all" or "Ready for...?".',
    'Open with the most interesting specific detail from the brief (the feature, the result, the price, the date), never a generic greeting or a stock opening such as "Get ready", "Join us", "Don\'t miss", "Calling all" or "Ready for...?".',
  ),
  'Say "join us" at most once in a post, and never in the first line.',
  'Cut filler words such as fun, lively, exciting, amazing, fantastic and perfect: use the specific detail instead.',
  sharedRule(
    'Include the key details clearly: what it is, the date, the time, the price if relevant, and how to book or join. When the brief gives a price, an age rule, a doors time or how booking and payment work, state them plainly.',
    'Include the key details clearly: what it is, any date or time, the price if relevant, and how to get it or get in touch. When the brief gives a price or how ordering and payment work, state them plainly.',
  ),
  'Write times as 7pm or 7:30pm, never 7:00pm or 19:00.',
  'Never put URLs, bare domains, markdown links, source citations, or old booking links in any body copy. The system owns final CTA URLs.',
  'For Instagram, booking/joining instructions must only point people to the link in bio. Never put a URL, bare domain, booking link, or booking website in Instagram copy.',
  sharedRule(
    'Do not invent operational details. Only mention bookings, limited spaces, walk-ins, arrival rules, food service times, prices, hosts, age rules, or capacity if they are explicitly supplied in the brief.',
    'Do not invent operational details. Only mention bookings, limited availability, prices, delivery or turnaround times, named people, age rules, or capacity if they are explicitly supplied in the brief.',
  ),
  {
    pub: 'Talk about when something is happening the way a landlord would: "tonight", "tomorrow", "this Saturday". Use only the wording the timing block says is true for this post, and follow the timing block on whether the full date is needed as well.',
    business: 'Talk about when something is happening the way a person would: "tonight", "tomorrow", "this Saturday". Use only the wording the timing block says is true for this post, and follow the timing block on whether the full date is needed as well.',
  },
  'Write any specific date in full and properly cased as "Weekday Nth Month", for example "Friday 17th July". Never abbreviate or upper-case it (never "FRI 17 JUL"), and never run a relative word straight into it (never "this Friday 17th July"): use one or the other, or separate them, as in "this Friday, 17th July".',
  {
    pub: 'Sound like a real person talking to a regular, warm, local and plain-speaking.',
    business: 'Sound like a real person talking to a customer, warm and plain-speaking.',
  },
  'Do not be posh, corporate or salesy. Avoid words like premium, elevated, curated, sophisticated, exclusive and "hidden gem".',
  'Never use an em dash. Use a comma, a colon, brackets or a new sentence instead.',
  'Do not over-explain or pad the copy.',
];

function buildWritingRules(style: WritingStyle): string {
  return WRITING_RULES.map((rule) => (typeof rule === 'string' ? rule : (rule[style] ?? rule.business))).join('\n');
}

/**
 * Build the system prompt for multi-platform AI generation (v2).
 *
 * @param contentType - One of the 5 content types
 * @param tone - Tone profile key (e.g. 'friendly_warm')
 * @param brandVoice - Optional brand voice config from user profile
 */
export function buildSystemPrompt(
  contentType: ContentType,
  tone: string,
  brandVoice?: BrandVoiceConfig,
  brand?: BrandProfile,
  options: { keyPhraseSeed?: string } = {},
): string {
  const businessType = customBusinessType(brand);
  const businessDescription = businessType ? brand?.businessDescription?.trim() : undefined;
  // A typed-in hospitality type ("pub") keeps the 'business' wording it has always had.
  const general = !isHospitalityBusiness(businessType);
  const writingStyle: WritingStyle = !businessType ? 'pub' : general ? 'general' : 'business';
  const opening = businessType
    ? [
        'You are CheersAI, an expert social media copywriter.',
        `Business type: ${businessType}.`,
        ...(businessDescription ? [`About the business: ${businessDescription}`] : []),
        'Write as this business. Do not write as a pub or hospitality venue unless the business type says it is one.',
      ]
    : ['You are CheersAI, an expert hospitality social media copywriter.'];
  const lines: string[] = [
    ...opening,
    'Generate platform-specific copy for Facebook and Instagram from a single brief.',
    'Use British English throughout.',
    'Write in first-person plural ("we", "our", "us"). Never use "we" in object position.',
    'Write plain text only. Do not use markdown formatting, no **bold**, *italics*, _underscores_, # headings or backticks. Social platforms display these symbols literally.',
    'Use short paragraphs separated by line breaks so the copy is easy to scan. Avoid one solid block of text.',
    '',
    `Content type: ${contentType}`,
    CONTENT_TYPE_CONTEXT[contentType] ?? CONTENT_TYPE_CONTEXT.instant_post,
    '',
    'Platform rules:',
    general ? GENERAL_PLATFORM_RULES : PLATFORM_RULES,
  ];

  // Add voice instructions
  if (brandVoice) {
    lines.push('', 'Brand voice:', buildVoiceInstructions(brandVoice));
  } else {
    const voiceConfig: BrandVoiceConfig = {
      tone,
      style: null,
      defaultCta: null,
      platformSignatures: {},
    };
    lines.push('', 'Tone:', buildVoiceInstructions(voiceConfig));
  }

  lines.push('', 'Writing rules:', buildWritingRules(writingStyle));

  // Brand-specific voice configured in Settings → Brand Voice. The banned
  // phrase list always includes the system clichés, the post-process scrubs
  // them deterministically, so the model must be steered away from them here
  // or whole sentences get rewritten/removed after generation.
  const brandLines = [
    brand ? describeToneTargets(brand) : null,
    // One or two saved phrases per post, rotated, so the same ones stop
    // recurring ("Bring your mates" was in 10 of 66 scheduled posts).
    brand ? formatListLine('Weave in one of these phrases only if it fits naturally', pickKeyPhrases(brand.keyPhrases, options.keyPhraseSeed)) : null,
    brand ? formatListLine('Do not mention', brand.bannedTopics) : null,
    formatListLine('Never use these phrases', mergedBannedPhrases(brand?.bannedPhrases ?? [])),
    brand ? formatListLine("The brand's own hashtags, to use first whenever hashtags are wanted", brand.defaultHashtags, ' ') : null,
    brand ? formatListLine('Emojis that suit the brand, whenever emojis are wanted', brand.defaultEmojis, ' ') : null,
  ].filter(isNonEmptyString);
  if (brandLines.length) {
    lines.push('', 'Brand specifics:', ...brandLines);
  }

  if (businessType) {
    lines.push('', 'Grammar and point of view:', getBusinessVoiceRules());
  } else {
    lines.push('', 'Examples of the right style:', getFewShotExamples());
  }

  lines.push(
    '',
    'Output JSON matching the schema exactly. Do not include any commentary.',
  );

  return lines.join('\n');
}

/**
 * Build the user prompt from a content brief (v2).
 *
 * @param brief - The content brief from the creation wizard
 * @param modifier - Optional regeneration modifier (AI-03)
 * @param context - Optional media + schedule context from the create wizard
 */
export function buildUserPrompt(
  brief: ContentBrief,
  modifier?: string,
  context?: {
    scheduledAt?: string | null;
    eventStart?: string;
    promotionStart?: string;
    promotionEnd?: string;
    promotionDateMode?: 'range' | 'ends_on';
    temporalProximity?: string;
    timingLabel?: string;
    temporalInstruction?: string;
    proximityLabel?: string | null;
    effectivePublishAt?: string;
    publishAtKind?: 'scheduled' | 'now';
    absoluteDateLabel?: string;
    allowedRelativeWording?: string[];
    forbiddenRelativeWording?: string[];
    requiresAbsoluteDate?: boolean;
    media?: Array<{
      id: string;
      fileName: string;
      mediaType: 'image' | 'video';
      tags: string[];
      aspectClass?: 'square' | 'story' | 'landscape';
    }>;
    slotLabel?: string; // e.g. "Event day", "2 weeks out", "Launch", "Week 3"
    /** This post's job and the earlier posts of its campaign (B3). */
    campaign?: CampaignSlotPlan;
    /** The brand is not a hospitality venue, so no event or venue examples. */
    generalBusiness?: boolean;
    /** The post as it reads now, per platform, when it is being edited rather than written. */
    currentCopy?: Partial<Record<string, string>>;
  },
): string {
  const sections: string[] = [];

  sections.push(`Title: ${brief.title}`);

  const facts = brief.contentType === 'event' ? brief.facts : undefined;
  if (brief.prompt) {
    // Imported notes are often written as web copy with their own headline
    // ("Get ready for a huge themed Friday night"), which the model copied.
    sections.push(facts
      ? `Venue notes (facts to draw on; never reuse their headline or wording): ${brief.prompt}`
      : `Description: ${brief.prompt}`);
  }

  sections.push(`Platforms: ${brief.platforms.join(', ')}`);
  sections.push(`Tone: ${brief.tone}`);
  sections.push(`Length preference: ${brief.lengthPreference}`);

  if (brief.ctaStyle !== 'default') {
    sections.push(`CTA style: ${brief.ctaStyle}`);
  }

  if (brief.proofPoints.length) {
    sections.push(`Proof points to incorporate: ${brief.proofPoints.join('; ')}`);
  }

  if (brief.includeHashtags) {
    const topicTags = context?.generalBusiness
      ? 'one or two that name the subject of the post'
      : 'one or two that name the kind of event (for example #MusicBingo or #QuizNight)';
    const genericTags = context?.generalBusiness ? 'no generic tags.' : 'no generic tags such as #FunNightOut.';
    sections.push(
      `Hashtags: at most ${INSTAGRAM_HASHTAG_LIMIT} on Instagram and 3 on Facebook. Start with the brand's own hashtags that fit, then ${topicTags}. Never use a person's name as a hashtag, and ${genericTags}`,
    );
  } else {
    sections.push('Do not include hashtags.');
  }

  if (!brief.includeEmojis) {
    sections.push('Avoid emojis entirely.');
  } else {
    sections.push("Use one or two emojis where they add something, preferably the brand's own, and never more than three.");
  }

  const ctaInstruction = buildCtaInstruction(
    brief.contentType,
    brief.ctaLinks,
    brief.contentType === 'event' ? brief.eventName : null,
    context?.generalBusiness,
  );
  if (ctaInstruction) {
    sections.push(ctaInstruction);
  }

  // Content-type-specific fields. The event date is deliberately NOT pushed as a
  // raw ISO string here: the timing block below states it once, in house style,
  // so the model has no second, differently formatted copy of it to echo.
  if (brief.contentType === 'event') {
    sections.push(`Event name: ${brief.eventName}`);
    sections.push(`Event time: ${brief.eventTime}`);
    if (brief.venue) sections.push(`Venue: ${brief.venue}`);
    if (brief.eventEndDate) sections.push(`Event end date: ${brief.eventEndDate}`);
    const factBlock = renderEventFacts(facts);
    if (factBlock) sections.push(factBlock);
  }

  if (brief.contentType === 'promotion') {
    sections.push(`Offer: ${brief.offerSummary}`);
    sections.push(`Offer ends: ${brief.endDate}`);
    if (brief.couponCode) sections.push(`Coupon code: ${brief.couponCode}`);
    if (brief.startDate) sections.push(`Offer starts: ${brief.startDate}`);
  }

  if (brief.contentType === 'weekly_recurring') {
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const days = brief.daysOfWeek.map((d) => dayNames[d] ?? String(d));
    sections.push(`Days of week: ${days.join(', ')}`);
    sections.push(`Time: ${brief.time}`);
  }

  // One timing block owns every date claim in the prompt. Previously the same
  // facts arrived as five separate lines ("Post scheduled for", two differently
  // formatted "Event date" lines, "Timing tone", "Timing label", "Relative date
  // wording") which could and did contradict each other.
  //
  // NOTE: context.proximityLabel (e.g. "THIS FRIDAY", "FRIDAY 17TH JULY") is the
  // uppercase image-overlay label. It is deliberately NOT injected here: telling
  // the model to echo it leaked abbreviated/relative date styling into the body
  // copy ("this FRI 17 JUL").
  const timingBlock = buildTimingBlock(brief, context);
  if (timingBlock) {
    sections.push(timingBlock);
  }

  // Narrative intent only. Every factual date claim lives in the timing block
  // above, so these two can no longer contradict each other.
  if (context?.temporalInstruction) {
    sections.push(`Timing intent: ${context.temporalInstruction}`);
  }

  if (context?.temporalProximity) {
    sections.push(`Timing tone: ${context.temporalProximity}.`);
  }

  sections.push(
    context?.generalBusiness
      ? 'Accuracy guardrails: do not invent booking requirements, limited availability, prices, delivery or turnaround times, people\'s names, age rules, or other practical details unless they are stated in this brief. If a detail is not supplied, leave it out.'
      : 'Accuracy guardrails: do not invent booking requirements, limited availability, walk-in rules, food service times, prices, host names, age rules, or venue logistics unless they are stated in this brief. If a detail is not supplied, leave it out.',
  );

  // Temporal framing, gives the AI label-specific narrative context for multi-date schedules
  if (context?.slotLabel) {
    const temporal = buildTemporalInstructions(context.slotLabel);
    if (temporal) {
      sections.push(temporal);
    }
  }

  if (context?.campaign) {
    sections.push(renderCampaignPlan(context.campaign, context.generalBusiness));
  }

  // Media metadata from the create wizard (selected before generation)
  if (context?.media?.length) {
    const mediaLines = context.media.map((m, i) => {
      const parts = [`${i + 1}. ${m.mediaType === 'video' ? 'Video' : 'Image'}: ${m.fileName}`];
      if (m.tags.length) parts.push(`tags: ${m.tags.join(', ')}`);
      if (m.aspectClass) parts.push(`format: ${m.aspectClass}`);
      return parts.join(' | ');
    });
    sections.push(
      `Attached media (${context.media.length} item${context.media.length === 1 ? '' : 's'}):\n${mediaLines.join('\n')}\nUse media metadata only when it is explicit; do not invent visual details that are not present in the filename or tags.`
    );
  }

  const current = Object.entries(context?.currentCopy ?? {}).filter(([, text]) => text?.trim());
  if (current.length) {
    sections.push(
      [
        'Edit the current post below; do not write a new one. Keep its facts, names, prices, times and wording except where the instruction needs a change. Leave web addresses out of the body and put hashtags in the hashtags field.',
        ...current.map(([platform, text]) => `Current ${platform} post:\n<<<\n${text!.trim()}\n>>>`),
      ].join('\n'),
    );
  }

  // AI-03: Append regeneration modifier
  if (modifier) {
    sections.push(`\nAdditional instruction: ${modifier}`);
  }

  return sections.join('\n');
}

type EventFacts = NonNullable<Extract<ContentBrief, { contentType: 'event' }>['facts']>;

/**
 * The management app's facts about the event as the only facts to use
 * (tasks/SPEC-event-copy-engine.md B2). Price, age rules, doors and booking were
 * the facts missing from scheduled posts in the 17 October 2026 review.
 */
function renderEventFacts(facts: EventFacts | undefined): string | null {
  if (!facts) return null;
  const lines = [
    facts.category ? `- Kind of event: ${facts.category}` : null,
    facts.times ? `- Times: ${facts.times}` : null,
    facts.price ? `- Price: ${facts.price}` : null,
    facts.booking ? `- Booking: ${facts.booking}` : null,
    facts.host ? `- Host: ${facts.host}` : null,
    facts.highlights?.length ? `- Highlights: ${facts.highlights.join('; ')}` : null,
    facts.pastEvent ? `- From previous nights: ${facts.pastEvent}` : null,
  ].filter((line): line is string => Boolean(line));
  const faqs = (facts.faqs ?? []).map((faq) => `- ${faq.question} ${faq.answer}`);
  if (!lines.length && !faqs.length) return null;
  return [
    'Event facts from the venue\'s own events system. Use only these facts. Where they matter, state the price, any age rule, the doors time and how booking and payment work:',
    ...lines,
    ...(faqs.length ? ['Questions people ask, with the venue\'s answers:', ...faqs] : []),
  ].join('\n');
}

type TimingBlockContext = Parameters<typeof buildUserPrompt>[2];

function toZoned(iso: string | null | undefined): DateTime | null {
  if (!iso) return null;
  const dt = DateTime.fromISO(iso, { zone: DEFAULT_TIMEZONE });
  return dt.isValid ? dt : null;
}

/** Plain-English gap, e.g. "5 days after this post publishes". */
function describeGap(publishAt: DateTime, target: DateTime): string | null {
  const gap = calendarDayGap(publishAt, target);
  if (gap === 0) return 'the same day this post publishes';
  if (gap === 1) return 'the day after this post publishes';
  if (gap === -1) return 'the day before this post publishes';
  if (gap > 1) return `${gap} days after this post publishes`;
  return `${Math.abs(gap)} days before this post publishes`;
}

/**
 * The single source of every date claim in the user prompt.
 *
 * States when the post goes out, when the thing being promoted happens, how far
 * apart they are, the house-style form of the date, and which relative words
 * would be false. The permitted and forbidden vocabulary comes from
 * splitRelativeWording, the same day banding that drives the image overlay
 * label, so the caption and the image can never make contradictory claims.
 */
function buildTimingBlock(brief: ContentBrief, context?: TimingBlockContext): string | null {
  const publishAt = toZoned(
    context?.effectivePublishAt
      ?? context?.scheduledAt
      ?? (brief.contentType === 'instant_post' ? brief.scheduledFor : null),
  );

  const eventAt = toZoned(context?.eventStart)
    ?? (brief.contentType === 'event' && brief.eventDate && brief.eventTime
      ? toZoned(`${brief.eventDate}T${brief.eventTime}`)
      : null);
  const promotionStart = toZoned(context?.promotionStart);
  const promotionEnd = toZoned(context?.promotionEnd);

  const lines: string[] = [];

  if (publishAt) {
    const when = `${formatEventDateLong(publishAt)} at ${formatFriendlyTimeFromZoned(publishAt)}`;
    lines.push(
      context?.publishAtKind === 'now'
        ? `This post publishes immediately, today, ${when}.`
        : `This post publishes on ${when}.`,
    );
  }

  const subject = eventAt ?? promotionEnd;

  if (eventAt) {
    const gap = publishAt ? describeGap(publishAt, eventAt) : null;
    const at = `${formatEventDateLong(eventAt)} at ${formatFriendlyTimeFromZoned(eventAt)}`;
    lines.push(gap ? `The event is on ${at}, ${gap}.` : `The event is on ${at}.`);
  }

  if (promotionStart || promotionEnd) {
    const parts: string[] = [];
    if (promotionStart) parts.push(`starts ${formatEventDateLong(promotionStart)}`);
    if (promotionEnd) parts.push(`ends ${formatEventDateLong(promotionEnd)}`);
    const gap = publishAt && promotionEnd ? describeGap(publishAt, promotionEnd) : null;
    lines.push(gap ? `The promotion ${parts.join(', ')}, ${gap}.` : `The promotion ${parts.join(', ')}.`);
  }

  if (!lines.length) return null;

  const absoluteDateLabel = context?.absoluteDateLabel
    ?? (subject ? formatEventDateLong(subject) : null);
  if (absoluteDateLabel) {
    lines.push(
      context?.requiresAbsoluteDate === false
        ? `State the date as "${absoluteDateLabel}" if you state it at all. Never abbreviate or upper-case it (never "FRI 17 JUL"), and never run a relative word straight into it (never "this Friday 17th July").`
        : `State the full date at least once, written as "${absoluteDateLabel}". Never abbreviate or upper-case it (never "FRI 17 JUL"), and never run a relative word straight into it (never "this Friday 17th July").`,
    );
  }

  // Fall back to computing the vocabulary here when the caller did not supply
  // it, so there is exactly one implementation of the banding rules.
  const wording = context?.forbiddenRelativeWording || context?.allowedRelativeWording
    ? {
        allowed: context.allowedRelativeWording ?? [],
        forbidden: context.forbiddenRelativeWording ?? [],
      }
    : publishAt && subject
      ? splitRelativeWording(publishAt, subject, { proximityLabel: context?.proximityLabel })
      : null;

  if (wording) {
    if (wording.allowed.length) {
      lines.push(`You may describe it as happening ${quoteList(wording.allowed)}.`);
    }
    if (wording.forbidden.length) {
      lines.push(
        `Do not describe it as happening ${quoteList(wording.forbidden)}: that would be untrue for this post.`,
      );
    }
  }

  return `Timing (${DEFAULT_TIMEZONE}):\n${lines.map((line) => `- ${line}`).join('\n')}`;
}

function quoteList(values: string[]): string {
  const quoted = values.map((value) => `"${value}"`);
  if (quoted.length === 1) return quoted[0];
  return `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
}

function buildCtaInstruction(
  contentType: ContentType,
  ctaLinks?: PlatformCtaLinks | null,
  eventName?: string | null,
  generalBusiness?: boolean,
) {
  const links = ctaLinks ?? {};
  const lines: string[] = [];
  const defaultFacebookLabel = generalBusiness ? 'Find out more' : contentType === 'event' ? 'Book now' : 'Learn more';

  if (links.facebook) {
    lines.push(
      `Facebook event CTA URL is available from the source system and is canonical. Set facebook.cta_text to a short CTA such as "${defaultFacebookLabel}"; do not include any URL or domain in facebook.body because the system will append the canonical URL after generation.`,
    );
  }

  if (links.instagram) {
    lines.push(
      'Instagram event link-in-bio destination is available from the source system and is canonical. Put the CTA only in instagram.link_in_bio_line using natural link-in-bio wording. Do not put any URL, bare domain, direct booking link, or duplicate link-in-bio line in instagram.body.',
    );
    if (eventName?.trim()) {
      // The bio page lists every upcoming event, so the line must say which one (booking-line.ts).
      lines.push(
        `instagram.link_in_bio_line must name the event, by its name or the part of it before a colon, because the bio page lists several events: for example "${generalBusiness ? 'Find out more about' : 'Book'} ${bookingName(eventName)} through the link in our bio."${generalBusiness ? ' Only mention booking if the brief says people need to book.' : ''}`,
      );
    }
  }

  if (!lines.length) return null;
  return `CTA links:\n${lines.join('\n')}`;
}
