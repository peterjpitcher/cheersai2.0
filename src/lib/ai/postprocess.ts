import { DateTime } from "luxon";

import { nameEventInBookingLine } from "@/lib/ai/booking-line";
import { scrubBannedPhrases } from "@/lib/ai/voice";
import { openingOf, questionsIn, type CampaignSlotPlan } from "@/lib/ai/slot-jobs";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { formatEventDateLong } from "@/lib/utils/date";
import { collapseWhitespacePreservingBreaks, stripMarkdown } from "@/lib/utils/markdown";
import { stripDirectLinks, stripDirectLinkSentences } from "@/lib/utils/social-links";
import {
  cleanCopyArtifacts,
  normalizeHashtags,
  sanitizeCtaText,
  sanitizePublishBody,
} from "@/lib/publishing/copy-rules";
import type { InstantPostInput } from "@/lib/create/schema";
import type { MetaPlatform as PublishingPlatform, PlatformCtaLinks } from "@/types/content";

import type { AiGenerationResponse } from "./schemas";

export type Platform = InstantPostInput["platforms"][number];

interface PostProcessOptions {
  body: string;
  platform: Platform;
  input: InstantPostInput;
  scheduledFor?: Date | null;
  context?: Record<string, unknown>;
  bannedTopics?: string[];
  bannedPhrases?: string[];
}

const AM_PM_CASE = /\b(\d{1,2})(?::(\d{2}))?\s?(AM|PM)\b/g;
const ON_THE_HOUR = /\b(\d{1,2}):00\s?(am|pm)\b/gi;
const COUNTDOWN_PATTERNS: RegExp[] = [
  /\bjust\s+(?:one|1|a)\s+week(?:\s+left)?\b/gi,
  /\bonly\s+(?:one|1|a)\s+week(?:\s+left)?\b/gi,
  /\blast\s+few\s+days\b/gi,
  /\b(hurry|rush)\b[^.]*\b(ends|over)\b/gi,
  /\blast\s+chance\b/gi,
  /\bending\s+soon\b/gi,
];

// Newline-safe: only matches spaces/tabs before punctuation, never newlines,
// so paragraph breaks are preserved.
const SPACE_BEFORE_PUNCT = /[^\S\r\n]+([,.;!?])/g;
const LINK_IN_BIO_LANGUAGE_PATTERN = /\b(?:link[-\s]in[-\s](?:our\s+|the\s+)?bio|details? in (?:our\s+|the\s+)?bio)\b/i;
const BOOKING_INTENT_PATTERN = /\b(book|booking|bookings|reserve|reservation|table|tickets?|seats?|spots?)\b/i;
// A standalone imperative booking CTA line, e.g. "Book now!", "Reserve your
// table!", "Book ASAP". Restricted to the unambiguous booking verbs book/reserve
// (not grab/get/claim, which collide with narrative like "Get comfy and grab a
// seat"). Ends on a booking object/timing word, tolerating trailing emoji.
const BARE_BOOKING_CTA_LINE =
  /^(?:book|reserve)\b[^.\n!?]{0,40}?\b(?:now|today|tonight|table|tables|tickets?|seats?|spots?|places?|online|early|ahead|soon|asap)\b[\s!.…️‍⃣\p{Emoji_Modifier}\p{Extended_Pictographic}]*$/iu;

function normaliseTimes(value: string): string {
  let output = value.replace(AM_PM_CASE, (_, hour: string, mins: string | undefined, suffix: string) => {
    const lowered = suffix.toLowerCase();
    if (!mins || mins === "00") {
      return `${hour}${lowered}`;
    }
    return `${hour}:${mins}${lowered}`;
  });
  output = output.replace(ON_THE_HOUR, (_, hour: string, suffix: string) => `${hour}${suffix}`);
  return output;
}

function normaliseWhitespace(value: string): string {
  return collapseWhitespacePreservingBreaks(value.replace(SPACE_BEFORE_PUNCT, "$1"));
}

const CURLY_APOSTROPHES = /[‘’]/g;

function normaliseApostrophes(value: string): string {
  return value.replace(CURLY_APOSTROPHES, "'");
}

// House style bans the em dash (U+2014) in published copy. It is written as a
// unicode escape throughout, because this repo's own source must not contain
// the character literally either.
const EM_DASH = "\u2014";
// A line that opens with an em dash is an attribution or signature line. The
// signature form used everywhere else in this codebase is the double hyphen.
const ATTRIBUTION_DASH = /^([ \t]*)\u2014[ \t]*/gm;
// A dash between two numbers is a range, e.g. "6pm to 8pm", so it reads as "to".
const NUMERIC_RANGE_DASH = /(\d(?:\s?[ap]m)?)[ \t]*\u2014[ \t]*(\d)/gi;

export function containsEmDash(value: string): boolean {
  return value.includes(EM_DASH);
}

/**
 * Swap em dashes for the punctuation a person would have used, so generated
 * copy is repaired rather than rejected. Attribution lines take the double
 * hyphen and number ranges take "to"; every other dash becomes a comma, a colon
 * or a sentence break depending on the clauses either side of it.
 */
export function replaceEmDashes(value: string): string {
  if (!containsEmDash(value)) return value;
  const withoutSpecialCases = value
    .replace(ATTRIBUTION_DASH, "$1-- ")
    .replace(NUMERIC_RANGE_DASH, "$1 to $2");
  return replaceSentenceEmDashes(withoutSpecialCases);
}

function replaceSentenceEmDashes(value: string): string {
  const parts = value.split(EM_DASH);
  if (parts.length === 1) return value;

  let output = parts[0];

  for (let index = 1; index < parts.length; index += 1) {
    const left = output.replace(/[ \t]+$/, "");
    const right = parts[index].replace(/^[ \t]+/, "");

    // Nothing to attach the dash to on one side, or the model already wrote the
    // real punctuation next to it. Drop the dash on its own.
    if (!left.trim().length || !right.length || /^[.!?,;:\n]/.test(right)) {
      output = left + right;
      continue;
    }
    if (/[.!?,;:]$/.test(left)) {
      output = `${left} ${right}`;
      continue;
    }

    if (trailingClause(left).includes(",")) {
      // The clause already carries a comma, so a second one would read as a
      // splice. Start a new sentence instead.
      output = `${left}. ${capitaliseFirst(right)}`;
    } else if (leadingClause(right).includes(",")) {
      // The dash is introducing a series ("the lot: food, drinks and music"),
      // which is what a colon is for.
      output = `${left}: ${right}`;
    } else {
      output = `${left}, ${right}`;
    }
  }

  return output;
}

/** The run of text back to the start of the sentence the dash sits in. */
function trailingClause(value: string): string {
  return /[^.!?\n]*$/.exec(value)?.[0] ?? value;
}

/** The run of text forward to the end of the sentence the dash sits in. */
function leadingClause(value: string): string {
  return /^[^.!?\n]*/.exec(value)?.[0] ?? value;
}

function capitaliseFirst(value: string): string {
  return value.replace(/^\p{Ll}/u, (character) => character.toUpperCase());
}

const SENTENCE_BOUNDARY = /(?<=[.!?])\s+/;

/**
 * Remove whole sentences matched by `shouldRemove`, line by line. If a line
 * matches but none of its individual sentences do (the match spans a sentence
 * boundary), the whole line is dropped.
 */
export function removeSentencesMatching(
  value: string,
  shouldRemove: (text: string) => boolean,
): { value: string; removed: boolean } {
  let removed = false;
  const lines = value.split("\n").map((line) => {
    if (!line.trim() || !shouldRemove(line)) return line;
    const sentences = line.split(SENTENCE_BOUNDARY).filter(Boolean);
    const kept = sentences.filter((sentence) => !shouldRemove(sentence));
    if (kept.length === sentences.length) {
      removed = true;
      return "";
    }
    removed = true;
    return kept.join(" ").trim();
  });
  return { value: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), removed };
}

/**
 * Remove whole sentences containing a banned phrase or topic. Deleting just
 * the phrase leaves broken grammar ("Bring your friends and family for. Book
 * now!"), so the containing sentence goes instead. Matching is
 * apostrophe-insensitive (curly vs straight). If sentence removal would empty
 * the copy entirely, falls back to phrase-only deletion so something usable
 * survives.
 */
export function removeBannedPhraseSentences(value: string, phrases: readonly string[]): string {
  const patterns = phrases
    .map((phrase) => phrase.trim())
    .filter(Boolean)
    .map((phrase) => buildBannedTopicPattern(normaliseApostrophes(phrase)))
    .filter((pattern): pattern is RegExp => Boolean(pattern));
  if (!patterns.length) return value;

  const matchesAny = (text: string) => {
    const haystack = normaliseApostrophes(text);
    return patterns.some((pattern) => {
      pattern.lastIndex = 0;
      return pattern.test(haystack);
    });
  };

  if (!matchesAny(value)) return value;
  const result = removeSentencesMatching(value, matchesAny);
  if (result.value.length) return result.value;
  return cleanCopyArtifacts(scrubBannedTopics(value, [...phrases]));
}

function parseIsoDate(input: unknown): Date | null {
  if (typeof input !== "string") return null;
  const parsed = new Date(input);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatCountdownDate(date: Date) {
  return DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE }).setLocale("en-GB").toFormat("cccc d LLLL");
}

function sanitiseCountdownLanguage(
  value: string,
  scheduledFor: Date | null | undefined,
  promotionEnd: Date | null | undefined,
) {
  if (!promotionEnd) return value;
  const scheduled = scheduledFor ?? null;
  if (!scheduled) return value;

  const diffMs = promotionEnd.getTime() - scheduled.getTime();
  const diffDays = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  if (Number.isNaN(diffDays) || diffDays <= 3) {
    return value;
  }

  // Drop whole sentences with premature countdown language, deleting only the
  // phrase left fragments like " to book!" behind.
  const removal = removeSentencesMatching(value, (text) =>
    COUNTDOWN_PATTERNS.some((pattern) => {
      pattern.lastIndex = 0;
      return pattern.test(text);
    }),
  );

  if (!removal.removed) return value;
  let updated = removal.value;

  const guidance = `It ends on ${formatCountdownDate(promotionEnd)}.`;
  if (!updated.toLowerCase().includes(guidance.toLowerCase())) {
    updated = `${updated.trim()} ${guidance}`.trim();
  }

  return updated.replace(/[^\S\r\n]{2,}/g, " ").replace(/\n{3,}/g, "\n\n");
}

function ensureLinkInBioOnce(value: string) {
  const phrase = "See the link in our bio for details.";
  const occurrences =
    value.match(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"))?.length ?? 0;
  if (occurrences <= 1) return value;
  let seen = 0;
  return value.replace(new RegExp(phrase, "gi"), () => {
    seen += 1;
    return seen === 1 ? phrase : "";
  });
}

export function postProcessGeneratedCopy({
  body,
  platform,
  input,
  scheduledFor,
  context,
  bannedTopics,
  bannedPhrases,
}: PostProcessOptions): string {
  let output = body.trim();
  output = stripMarkdown(output);
  output = normaliseWhitespace(output);
  output = normaliseTimes(output);
  // Runs before the sentence-level steps below so they see real boundaries.
  output = replaceEmDashes(output);

  if (bannedTopics?.length) {
    output = removeBannedPhraseSentences(output, bannedTopics);
  }

  if (bannedPhrases?.length) {
    output = removeBannedPhraseSentences(output, bannedPhrases);
  }

  const promotionEnd = parseIsoDate(context?.promotionEnd);
  if (promotionEnd) {
    output = sanitiseCountdownLanguage(output, scheduledFor, promotionEnd);
  }

  if (platform === "instagram") {
    output = ensureLinkInBioOnce(output);
  }

  if (!input.includeHashtags && platform !== "instagram") {
    output = output.replace(/#[\p{L}\w]+/gu, "").replace(/\n{3,}/g, "\n\n");
  }

  return normaliseWhitespace(output);
}

function scrubBannedTopics(value: string, topics: string[]) {
  const normalizedTopics = topics.map((topic) => topic.trim()).filter(Boolean);
  if (!normalizedTopics.length) return value;
  let output = value;
  for (const topic of normalizedTopics) {
    const pattern = buildBannedTopicPattern(topic);
    if (!pattern) continue;
    output = output.replace(pattern, "");
  }
  return output.replace(/[^\S\r\n]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Collapse apostrophe variants to a class so a phrase stored with a straight
// apostrophe ("you won't regret it") still matches the model's curly output
// ("you won’t regret it") and vice-versa, used everywhere banned phrases are
// matched, including the empty-body fallback in removeBannedPhraseSentences.
const APOSTROPHE_CLASS = "['‘’]";

function buildBannedTopicPattern(topic: string) {
  const escaped = escapeRegExp(topic).replace(/['‘’]/g, APOSTROPHE_CLASS);
  if (!escaped.length) return null;
  if (/\s/.test(topic)) {
    return new RegExp(escaped, "gi");
  }
  return new RegExp(`\\b${escaped}\\b`, "gi");
}

// ---------------------------------------------------------------------------
// Multi-platform postprocess pipeline (v2 AI generation)
// ---------------------------------------------------------------------------

// Matches a full emoji sequence (base pictograph + skin-tone modifiers,
// variation selectors, and ZWJ-joined continuations) so clamping counts and
// removes whole emoji, never leaving orphaned joiners or half a family emoji.
const EMOJI_REGEX =
  /\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F|\u20E3)*(?:\u200D\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)*)*/gu;

export interface PostprocessConfig {
  maxHashtags: Record<string, number>;
  maxEmojis: Record<string, number>;
  maxWords: Record<string, number>;
  bannedPhrases: readonly string[];
  platformSignatures: Record<string, string>;
  defaultCta: string | null;
  ctaLinks?: PlatformCtaLinks | null;
  /** Event start ISO (when present, event-date phrasing is normalised in the body). */
  eventStartIso?: string | null;
  /** Relative wording that is true for this post, e.g. ["this Saturday"]. */
  allowedRelativeWording?: string[];
  /**
   * Names the owner supplied (the event or post title), kept exactly as given:
   * the cliché clean-up must not turn "Christmas Extravaganza" into "Christmas night".
   */
  protectedTerms?: readonly string[];
  /** The event's name, on event posts only: the Instagram booking line must name it. */
  eventName?: string | null;
  /** Not a hospitality venue: never guess that a post wants the reader to book. */
  generalBusiness?: boolean;
}

/**
 * Reconcile how the event date is written in body copy, so the output does not
 * depend on the model following instructions.
 *
 * This used to delete every "this/next <weekday>" outright, which is why the
 * caption said "Saturday 19th September" while the image said "THIS SATURDAY".
 * Natural relative wording is now allowed where it is true, so this reconciles
 * instead of stripping:
 *
 * - a relative form that matches what is permitted is left alone;
 * - the wrong qualifier is corrected ("next Saturday" to "this Saturday");
 * - a relative form with no permitted counterpart collapses to the full date;
 * - a relative word run straight into the date ("this Friday 17th July") loses
 *   the qualifier, since that is the construction that implies the wrong week;
 * - abbreviated and non-ordinal dates still normalise to "Friday 17th July".
 *
 * Only the event's own weekday is targeted, so unrelated mentions ("every
 * Friday", a Sunday roast) are untouched. Idempotent: running it twice on its
 * own output changes nothing.
 */
function normaliseEventDatePhrasing(
  body: string,
  eventStartIso: string,
  allowedRelativeWording: string[] = [],
): string {
  const dt = DateTime.fromISO(eventStartIso, { zone: DEFAULT_TIMEZONE }).setLocale("en-GB");
  if (!dt.isValid) return body;

  const weekdayLong = dt.toFormat("cccc");
  const weekdayShort = weekdayLong.slice(0, 3);
  const monthLong = dt.toFormat("LLLL");
  const monthShort = monthLong.slice(0, 3);
  const absolute = formatEventDateLong(dt);
  const ordinalDay = absolute.replace(`${weekdayLong} `, "").replace(` ${monthLong}`, "");

  const esc = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const weekday = `(?:${esc(weekdayLong)}|${esc(weekdayShort)})`;
  const month = `(?:${esc(monthLong)}|${esc(monthShort)})`;
  const dayNum = `${dt.day}(?:st|nd|rd|th)?`;

  const permitted = new Set(allowedRelativeWording.map((form) => form.toLowerCase()));
  const allows = (qualifier: string) => permitted.has(`${qualifier} ${weekdayLong.toLowerCase()}`);
  const matchCase = (sample: string, value: string) =>
    sample[0] === sample[0]?.toUpperCase() ? value[0].toUpperCase() + value.slice(1) : value;

  // Rule 1: reconcile a relative qualifier in front of the event's own weekday,
  // optionally trailed by the date itself.
  let out = body.replace(
    new RegExp(
      `\\b(this|next)\\s+${weekday}\\b(\\s*,\\s*${dayNum}\\s+${month}|\\s+${dayNum}\\s+${month})?`,
      "gi",
    ),
    (match, qualifierRaw: string, trailingRaw?: string) => {
      const qualifier = qualifierRaw.toLowerCase();
      const trailing = trailingRaw ?? "";
      const glued = trailing.length > 0 && !trailing.includes(",");

      // "this Friday 17th July" reads as one phrase and implies a week that may
      // be wrong. The date alone is unambiguous.
      if (glued) return absolute;

      const separatedDate = trailing ? `, ${ordinalDay} ${monthLong}` : "";

      if (allows(qualifier)) {
        return `${matchCase(qualifierRaw, qualifier)} ${weekdayLong}${separatedDate}`;
      }

      const other = qualifier === "this" ? "next" : "this";
      if (allows(other)) {
        return `${matchCase(qualifierRaw, other)} ${weekdayLong}${separatedDate}`;
      }

      return absolute;
    },
  );

  // Rule 2: an abbreviated or non-ordinal event date normalises to the ordinal
  // absolute form, catches "Friday 17 July" and a bare "FRI 17 JUL". Idempotent
  // on an already-correct "Friday 17th July".
  out = out.replace(new RegExp(`\\b${weekday}\\s+${dayNum}\\s+${month}\\b`, "gi"), absolute);

  return out;
}

export interface PostprocessResult {
  copy: AiGenerationResponse & {
    linkedin?: { body: string; hashtags: string[] | null };
    pinterest?: { title: string; body: string; hashtags: string[] | null };
  };
  warnings: string[];
}

/**
 * Multi-platform post-processing pipeline for AI-generated copy (AI-06).
 *
 * Strips banned phrases, clamps hashtags/emojis/word counts, and appends
 * platform signatures.
 */
export function postprocessCopy(
  raw: AiGenerationResponse,
  config: PostprocessConfig,
): PostprocessResult {
  const warnings: string[] = [];

  // Whether the publish composer will append a canonical CTA for each platform.
  // When it will, any bare "Book now!" in the body is a duplicate, stripped
  // inside processPlatformBody BEFORE the signature, so a trailing signature
  // line can't hide the CTA from the trailing-sentence strip. Facebook keys off
  // a cta_text or a Facebook link; Instagram keys off a configured link (the
  // composer always adds a link-in-bio line when one is set).
  const facebookCtaText = sanitizeCtaText(raw.facebook.cta_text);
  const willAppendFacebookCta = Boolean(facebookCtaText) || Boolean(config.ctaLinks?.facebook?.trim());
  const hasInstagramLink = Boolean(config.ctaLinks?.instagram?.trim());

  const facebook = processPlatformBody(raw.facebook.body, 'facebook', config, willAppendFacebookCta);
  const instagram = processPlatformBody(raw.instagram.body, 'instagram', config, hasInstagramLink);

  let instagramLinkInBioLine = sanitiseInstagramLinkInBioLine(
    raw.instagram.link_in_bio_line,
    hasInstagramLink,
    config.generalBusiness,
  );
  // An event post's booking line says which event to tap on the bio page, which lists them all
  // (booking-line.ts). Settled before the body is tidied, so the body never keeps its own.
  const eventName = config.eventName?.trim();
  if (hasInstagramLink && eventName) {
    instagramLinkInBioLine = nameEventInBookingLine(instagramLinkInBioLine, eventName, {
      generalBusiness: config.generalBusiness,
    });
  }
  const instagramSanitised = sanitiseInstagramBody(
    instagram,
    Boolean(instagramLinkInBioLine),
  );

  if (instagramSanitised.removedDirectLink && hasInstagramLink && !instagramLinkInBioLine) {
    instagramLinkInBioLine = defaultInstagramLinkInBioLine(raw.instagram.body, config.generalBusiness);
  }

  const instagramBody = instagramSanitised.body;

  // Clamp and normalise hashtags per platform. The publish composer owns final
  // hashtag placement, so body hashtag blocks are removed separately.
  const fbHashtags = normalizeHashtags(raw.facebook.hashtags, 'facebook', config.maxHashtags['facebook'] ?? 5) ?? [];
  const igHashtags = normalizeHashtags(raw.instagram.hashtags, 'instagram', config.maxHashtags['instagram'] ?? 10) ?? [];

  // Deterministically fix event-date phrasing so the output does not rely on the
  // model following the prompt instructions.
  const eventStartIso = config.eventStartIso;
  const allowedWording = config.allowedRelativeWording ?? [];
  const facebookFinal = eventStartIso
    ? normaliseEventDatePhrasing(facebook, eventStartIso, allowedWording)
    : facebook;
  const instagramFinal = eventStartIso
    ? normaliseEventDatePhrasing(instagramBody, eventStartIso, allowedWording)
    : instagramBody;

  return {
    copy: {
      facebook: {
        body: facebookFinal,
        cta_text: facebookCtaText,
        hashtags: fbHashtags,
      },
      instagram: {
        body: instagramFinal,
        hashtags: igHashtags,
        link_in_bio_line: instagramLinkInBioLine,
      },
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// House-style check (tasks/SPEC-event-copy-engine.md B1)
// ---------------------------------------------------------------------------

/** Openings that tell the reader nothing about the event. */
const FORMULAIC_OPENER =
  /^\W*(?:get ready|join us|don'?t miss|tonight'?s the night|tonight is the night|calling all|are you ready|ready for|it'?s time|mark your calendars?|save the date|guess what)\b/i;
/** Words that fill space instead of saying something specific. */
const FILLER_WORD = /\b(?:fun|fun-filled|lively|exciting|amazing|fantastic|perfect|incredible)\b/gi;
/** Questions that ask for nothing real, or ask people to tag, share or comment. */
const EMPTY_QUESTION =
  /\bwho(?:'s| is| are you)? (?:coming|joining|ready|excited|in|bringing)\b|\btag (?:a|your) (?:mates?|friends?|pals?|partner)\b|\bshare this(?: post)?\b|\bcomment below\b/i;

/** The words a line starts with, compared without case, punctuation or emoji. */
function leadingWords(text: string, count: number): string {
  return normaliseApostrophes(text)
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/\.{3}$/, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, count)
    .join(" ");
}

/** Openings count as the same when their first three words are (the Tinsel & Tipples posts all began "Hot mulled cider"). */
const sameOpening = (a: string, b: string): boolean => {
  const lead = leadingWords(a, 3);
  return lead.split(" ").length === 3 && lead === leadingWords(b, 3);
};

/** Questions count as the same when their first four words are. */
const sameQuestion = (a: string, b: string): boolean => {
  const lead = leadingWords(a, 4);
  return lead.length > 0 && lead === leadingWords(b, 4);
};

/**
 * Where a post breaks its campaign plan (tasks/SPEC-event-copy-engine.md B3): a question when the
 * plan saves questions for other posts, an opening or a question another post already used.
 */
function campaignPlanIssues(platform: string, text: string, plan: CampaignSlotPlan): string[] {
  const issues: string[] = [];
  const questions = questionsIn(text);
  if (!plan.allowQuestion && questions.length) {
    issues.push(`${platform}: ask no question in this post; the campaign plan keeps questions for other posts.`);
  }
  const opening = openingOf(text);
  const repeated = plan.earlierOpenings.find((earlier) => sameOpening(opening, earlier));
  if (repeated) {
    issues.push(`${platform}: open differently from the campaign's other posts; "${opening.slice(0, 60)}" starts like "${repeated.slice(0, 60)}".`);
  }
  for (const question of questions) {
    const asked = plan.earlierQuestions.find((earlier) => sameQuestion(question, earlier));
    if (asked) issues.push(`${platform}: ask something new; another post in this campaign already asked "${asked.slice(0, 80)}".`);
  }
  return issues;
}

/**
 * House-style problems in finished copy, as instructions the model can act on
 * when it rewrites. Empty when the copy passes. Applies to both platforms'
 * bodies; the composer adds booking lines and hashtags separately. With a
 * campaign plan, the post is also held to it.
 */
export function findCopyIssues(
  copy: AiGenerationResponse,
  platforms: readonly string[] = ["facebook", "instagram"],
  campaign?: CampaignSlotPlan,
): string[] {
  const issues = new Set<string>();
  const bodies = [["facebook", "Facebook", copy.facebook.body], ["instagram", "Instagram", copy.instagram.body]] as const;
  // Only the platforms the brief asked for: the model always returns both, and
  // a problem in copy nobody will see must not cost a rewrite or a warning.
  for (const [key, platform, body] of bodies) {
    if (!platforms.includes(key)) continue;
    const text = normaliseApostrophes(body ?? "").trim();
    if (!text) continue;
    const firstLine = text.split("\n").find((line) => line.trim()) ?? "";
    if (FORMULAIC_OPENER.test(firstLine)) {
      issues.add(`${platform}: open with the most interesting specific detail, not a stock opening such as "${firstLine.split(/[.!?]/)[0].trim().slice(0, 40)}".`);
    }
    const joinUs = text.match(/\bjoin us\b/gi)?.length ?? 0;
    if (joinUs > 1) issues.add(`${platform}: say "join us" at most once.`);
    const fillers = text.match(FILLER_WORD) ?? [];
    if (fillers.length > 1) issues.add(`${platform}: cut filler words (${[...new Set(fillers.map((word) => word.toLowerCase()))].join(", ")}); use the specific detail instead.`);
    const questions = questionsIn(text);
    if (questions.length > 1) issues.add(`${platform}: ask at most one question.`);
    if (questions.some((question) => EMPTY_QUESTION.test(question)) || EMPTY_QUESTION.test(text)) {
      issues.add(`${platform}: drop questions like "Who's coming?" and any request to tag, share or comment; ask only about the event itself, or ask nothing.`);
    }
    if (campaign) {
      for (const issue of campaignPlanIssues(platform, text, campaign)) issues.add(issue);
    }
  }
  return [...issues];
}

/**
 * Swap each protected name for a placeholder no phrase rule can match, and
 * give back a function that puts the names back afterwards.
 */
function shieldTerms(text: string, terms: readonly string[] | undefined): { text: string; restore: (value: string) => string } {
  const names = [...new Set((terms ?? []).map((term) => term.trim()).filter((term) => term.length > 2))]
    .sort((a, b) => b.length - a.length);
  if (!names.length) return { text, restore: (value) => value };
  let shielded = text;
  names.forEach((name, index) => {
    const pattern = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    shielded = shielded.replace(pattern, `\uE000${index}\uE001`);
  });
  return {
    text: shielded,
    restore: (value) => value.replace(/\uE000(\d+)\uE001/g, (_match, index: string) => names[Number(index)] ?? ""),
  };
}

/**
 * Process a single platform body: strip banned phrases, clamp emojis,
 * enforce word limit, and append signature.
 */
function processPlatformBody(
  body: string,
  platform: string,
  config: PostprocessConfig,
  stripBareCta = false,
): string {
  // Strip markdown the platforms would otherwise render literally (e.g. **bold**)
  let output = stripMarkdown(body);

  // House style bans the em dash. Swap it for the mark a person would have used
  // before the sentence-level steps below run, so they see real boundaries.
  output = replaceEmDashes(output);

  // House style for times: "7pm", "7:30pm", never "7:00pm" or "7:00 PM".
  output = normaliseTimes(output);

  // Replace known clichés with natural alternatives first (keeps the sentence
  // intact), then drop the whole containing sentence for any banned phrase
  // left over, deleting just the phrase produces broken grammar ("Bring your
  // friends and family for. Book now!").
  const shielded = shieldTerms(output, config.protectedTerms);
  output = scrubBannedPhrases(shielded.text).value;
  output = removeBannedPhraseSentences(output, config.bannedPhrases);
  output = shielded.restore(output);

  // Collapse stray spaces from removals while preserving paragraph breaks
  output = collapseWhitespacePreservingBreaks(output);

  // Clamp emoji count
  const maxEmojis = config.maxEmojis[platform] ?? 3;
  output = clampEmojis(output, maxEmojis);

  // Enforce word limit (truncate at sentence boundary)
  const maxWords = config.maxWords[platform];
  if (maxWords) {
    output = truncateAtSentenceBoundary(output, maxWords);
  }

  // Remove a bare booking CTA the composer will re-append, BEFORE the
  // signature, so a trailing signature line can't hide the CTA from the strip.
  if (stripBareCta) {
    output = stripBareBookingCtaLines(output);
  }

  // Append platform signature if provided. The signature is user-supplied, so
  // it gets the same em dash treatment as the body.
  const signature = config.platformSignatures[platform];
  if (signature) {
    output = `${output}\n${replaceEmDashes(signature)}`;
  }

  return sanitizePublishBody(platform as PublishingPlatform, output);
}

/**
 * Remove a standalone bare booking CTA line (e.g. "Book now!") from a Facebook
 * body. The publish composer appends the canonical linked CTA ("Book now:
 * {url}") from the cta_text field, so a bare CTA in the body is a duplicate.
 * Only short (<=6 word) standalone imperative lines are removed; narrative
 * sentences that merely mention booking are preserved.
 */
function stripBareBookingCtaLines(body: string): string {
  const kept = body.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true; // keep blanks; collapsed below
    if (trimmed.split(/\s+/).length > 6) return true; // too long to be a bare CTA
    return !BARE_BOOKING_CTA_LINE.test(trimmed);
  });
  return stripTrailingBareBookingCtaSentence(kept.join("\n").replace(/\n{3,}/g, "\n\n").trim());
}

/**
 * The model often tacks the bare CTA onto the end of a longer closing line
 * ("…for a great night. Book now!"), which the line filter above cannot catch
 * (the line as a whole exceeds six words). Drop that trailing sentence too,
 * the composer appends the canonical CTA after the body.
 */
function stripTrailingBareBookingCtaSentence(body: string): string {
  const lines = body.split("\n");
  const lastIndex = lines.length - 1;
  const lastLine = lines[lastIndex]?.trim() ?? "";
  if (!lastLine) return body;
  const sentences = lastLine.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length < 2) return body;
  const last = sentences[sentences.length - 1].trim();
  if (last.split(/\s+/).length > 6 || !BARE_BOOKING_CTA_LINE.test(last)) return body;
  lines[lastIndex] = sentences.slice(0, -1).join(" ").trim();
  return lines.join("\n").trim();
}

function sanitiseInstagramBody(
  body: string,
  hasSeparateLinkInBioLine: boolean,
): { body: string; removedDirectLink: boolean } {
  const withoutDirectLinks = stripDirectLinkSentences(body);
  const removedDirectLink = withoutDirectLinks !== body;
  let output = withoutDirectLinks;

  if (hasSeparateLinkInBioLine) {
    output = stripLinkInBioSentences(output);
  }

  return {
    body: cleanCopyArtifacts(output),
    removedDirectLink,
  };
}

function sanitiseInstagramLinkInBioLine(
  value: string | null,
  hasInstagramLink: boolean,
  generalBusiness?: boolean,
): string | null {
  if (!hasInstagramLink) return null;

  const cleaned = stripDirectLinks(stripMarkdown(value ?? ""));
  if (!cleaned) return null;
  if (!LINK_IN_BIO_LANGUAGE_PATTERN.test(cleaned)) {
    return defaultInstagramLinkInBioLine(value ?? "", generalBusiness);
  }

  return cleaned;
}

function defaultInstagramLinkInBioLine(source: string, generalBusiness?: boolean): string {
  // "book", "table" and "spots" mean a booking in a venue's copy, but not for, say,
  // a planner guide writing about a book or a habit table.
  return !generalBusiness && BOOKING_INTENT_PATTERN.test(source)
    ? "Link in bio to book."
    : "Details in bio.";
}

function stripLinkInBioSentences(value: string): string {
  return value
    .split("\n")
    .map((line) => {
      if (!LINK_IN_BIO_LANGUAGE_PATTERN.test(line)) return line;
      const sentences = line.split(/(?<=[.!?])\s+/).filter(Boolean);
      if (sentences.length <= 1) return "";
      return sentences
        .filter((sentence) => !LINK_IN_BIO_LANGUAGE_PATTERN.test(sentence))
        .join(" ");
    })
    .join("\n");
}

/** Clamp emoji count by removing excess emojis from end. */
function clampEmojis(value: string, max: number): string {
  const emojis = value.match(EMOJI_REGEX);
  if (!emojis || emojis.length <= max) return value;

  let count = 0;
  return value.replace(EMOJI_REGEX, (match) => {
    count += 1;
    return count <= max ? match : '';
  });
}

/**
 * Truncate text at sentence boundary nearest to word limit. Slices the
 * original string (rather than re-joining split words) so paragraph breaks
 * survive truncation.
 */
function truncateAtSentenceBoundary(value: string, maxWords: number): string {
  const words = [...value.matchAll(/\S+/g)];
  if (words.length <= maxWords) return value;

  // Slice the original string at the end of the last allowed word
  const cutoff = words[maxWords - 1];
  const truncated = value.slice(0, (cutoff.index ?? 0) + cutoff[0].length);

  // Try to find a sentence boundary
  const lastSentenceEnd = Math.max(
    truncated.lastIndexOf('.'),
    truncated.lastIndexOf('!'),
    truncated.lastIndexOf('?'),
  );

  if (lastSentenceEnd > truncated.length * 0.5) {
    return truncated.slice(0, lastSentenceEnd + 1).trim();
  }

  // No good sentence boundary -- just truncate at word limit and add period
  const result = truncated.trim();
  if (/[.!?]$/.test(result)) return result;
  return `${result}.`;
}
