import { DateTime } from "luxon";

import { isHospitalityBusiness } from "@/lib/ai/business-type";
import {
  containsEmDash,
  removeBannedPhraseSentences,
  removeSentencesMatching,
  replaceEmDashes,
} from "@/lib/ai/postprocess";
import { applyProofPoints, lintProofPoints, type ProofPointUsage } from "@/lib/ai/proof-points";
import { BANNED_PHRASES, detectBannedPhrases, reduceHype, scrubBannedPhrases } from "@/lib/ai/voice";
import type { InstantPostAdvancedOptions } from "@/lib/create/schema";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { containsDirectLink, extractDirectLinks, stripDirectLinks, stripDirectLinkSentences } from "@/lib/utils/social-links";
import type { CreatablePlatform } from '@/lib/platforms/registry';
import { PINTEREST_LIMITS } from "@/lib/publishing/pin";

export type Platform = CreatablePlatform;
export type Placement = "feed" | "story";

export type LintSeverity = "error" | "warning";

export interface LintIssue {
  code: string;
  message: string;
  severity: LintSeverity;
}

export interface LintResult {
  pass: boolean;
  issues: LintIssue[];
  metrics: {
    wordCount: number;
    charCount: number;
    hashtagCount: number;
    emojiCount: number;
    hasLinkInBio: boolean;
    hasUrl: boolean;
  };
}

/** Hard-failure lint codes, content would look broken or violate brand rules. */
const BLOCKING_LINT_CODES = new Set(["blocked_tokens", "banned_phrases"]);

/** Issues that are reported but never fail the lint. */
const ADVISORY_LINT_CODES = new Set(["day_name_mismatch"]);

function resolveSeverity(code: string): LintSeverity {
  return BLOCKING_LINT_CODES.has(code) ? "error" : "warning";
}

/** Returns true if any lint issue is a hard failure (severity "error"). */
export function hasBlockingIssues(result: LintResult): boolean {
  return result.issues.some((issue) => issue.severity === "error");
}

export interface ContractContext {
  platform: Platform;
  placement: Placement;
  advanced?: Partial<InstantPostAdvancedOptions> | null;
  context?: Record<string, unknown> | null;
  scheduledFor?: Date | null;
}

export interface ContractResolution {
  platform: Platform;
  placement: Placement;
  includeHashtags: boolean;
  includeEmojis: boolean;
  maxHashtags: number;
  maxEmojis: number;
  maxWords?: number;
  maxChars?: number;
  allowLinkInBio: boolean;
  hasLink: boolean;
}

export interface ChannelRuleResult {
  body: string;
  repairs: string[];
  proofPoint: ProofPointUsage | null;
}

const DEFAULT_ADVANCED: InstantPostAdvancedOptions = {
  toneAdjust: "default",
  lengthPreference: "standard",
  includeHashtags: true,
  includeEmojis: true,
  ctaStyle: "default",
};

const HASHTAG_PATTERN = /#[\p{L}\p{N}_]+/gu;
const EMOJI_PATTERN = /\p{Extended_Pictographic}/gu;
const LINK_IN_BIO_PATTERN = /\blink in (?:our|the)?\s*bio\b/gi;
const DAY_PATTERN = /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun)\b/gi;

const BLOCKED_WORDS = ["undefined", "null", "nan"];
const BLOCKED_PATTERNS: RegExp[] = [
  /\{\{[^}]*\}\}/g,
  /\[\[[^\]]*\]\]/g,
  /<\s*[a-z][^>]*>/gi,
  /\[object\s+object\]/gi,
  /\bas an ai language model\b/gi,
  /\bas a language model\b/gi,
];

const CLAIM_PATTERNS: Array<{ code: string; pattern: RegExp }> = [
  // Price patterns removed to allow user-specified prices to pass through
  // { code: "price", ... } regexes were too aggressive
  { code: "capacity", pattern: /\blimited (?:spaces|spots|seats|tables)\b/gi },
  { code: "capacity", pattern: /\bspaces are limited\b/gi },
  { code: "capacity", pattern: /\bselling fast\b/gi },
  { code: "capacity", pattern: /\bonly \d+ (?:spaces|spots|seats|tables)\b/gi },
  { code: "capacity", pattern: /\blast (?:few|remaining) (?:spaces|spots|seats|tables)\b/gi },
  { code: "capacity", pattern: /\bnearly sold out\b/gi },
  { code: "capacity", pattern: /\bsold out\b/gi },
  { code: "end_time", pattern: /\buntil\s+\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi },
  { code: "end_time", pattern: /\btill\s+\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi },
  { code: "end_time", pattern: /\buntil late\b/gi },
  { code: "end_time", pattern: /\btill late\b/gi },
  { code: "end_time", pattern: /\blate[- ]night\b/gi },
  { code: "end_time", pattern: /\bopen late\b/gi },
  { code: "food_time", pattern: /\bfood (?:served|serving|service|available)\b[^.]*\b(?:from|until|till|at)\b/gi },
  { code: "food_time", pattern: /\bkitchen (?:open|serving)\b[^.]*\b(?:from|until|till|at)\b/gi },
  { code: "food_time", pattern: /\bserving (?:food|dinner|lunch)\b[^.]*\b(?:from|until|till|at)\b/gi },
  { code: "age", pattern: /\b18\+\b/gi },
  { code: "age", pattern: /\b21\+\b/gi },
  { code: "age", pattern: /\bover\s+18s?\b/gi },
  { code: "age", pattern: /\badults? only\b/gi },
  { code: "age", pattern: /\bkids? (?:welcome|allowed)\b/gi },
  { code: "age", pattern: /\bfamily friendly\b/gi },
  { code: "age", pattern: /\ball ages\b/gi },
];

export function resolveAdvancedOptions(
  overrides?: Partial<InstantPostAdvancedOptions> | null,
): InstantPostAdvancedOptions {
  return {
    ...DEFAULT_ADVANCED,
    ...(overrides ?? {}),
  };
}

export function resolveContract({
  platform,
  placement,
  advanced,
  context,
}: ContractContext): ContractResolution {
  const resolvedAdvanced = resolveAdvancedOptions(advanced ?? context?.advanced as Partial<InstantPostAdvancedOptions>);
  const includeHashtags = Boolean(resolvedAdvanced.includeHashtags);
  const includeEmojis = Boolean(resolvedAdvanced.includeEmojis);
  const hasLink = Boolean(getContextString(context, "linkInBioUrl") || getContextString(context, "ctaUrl"));

  const maxHashtags =
    platform === "instagram"
      ? includeHashtags ? 6 : 0
      : platform === "linkedin"
        ? includeHashtags ? 5 : 0
        : includeHashtags ? 3 : 0;

  const maxEmojis = includeEmojis ? 3 : 0;

  return {
    platform,
    placement,
    includeHashtags,
    includeEmojis,
    maxHashtags,
    maxEmojis,
    maxWords: platform === "instagram" ? resolveCaptionWordLimit(context) : undefined,
    // LinkedIn's and Pinterest's own limits on a post's wording.
    maxChars: platform === "linkedin" ? 3000 : platform === "pinterest" ? PINTEREST_LIMITS.description : undefined,
    allowLinkInBio: platform === "instagram" && hasLink,
    hasLink,
  };
}

export function applyChannelRules({
  body,
  context,
  advanced,
  platform,
  placement,
  scheduledFor,
  businessType,
}: {
  body: string;
  platform: Platform;
  placement: Placement;
  context?: Record<string, unknown> | null;
  advanced?: Partial<InstantPostAdvancedOptions> | null;
  scheduledFor?: Date | null;
  /** brand_profile.business_type; left out means hospitality, so the pub checks apply. */
  businessType?: string | null;
}): ChannelRuleResult {
  const repairs: string[] = [];
  const contract = resolveContract({ platform, placement, advanced, context, scheduledFor });
  if (placement === "story") {
    if (body.trim().length) {
      repairs.push("story_caption_removed");
    }
    return { body: "", repairs, proofPoint: null };
  }

  let output = body.replace(/\r\n/g, "\n").trim();

  const blockedFound = findBlockedTokens(output);
  if (blockedFound.length) {
    output = stripBlockedTokens(output);
    repairs.push("blocked_tokens_removed");
  }

  const allowedClaims = resolveAllowedClaimCodes(context, businessType);
  const claimRemoval = stripDisallowedClaims(output, allowedClaims);
  if (claimRemoval.removedCodes.length) {
    output = claimRemoval.value;
    repairs.push(...claimRemoval.removedCodes.map((code) => `claims_${code}_removed`));
  }

  const bannedScrub = scrubBannedPhrases(output);
  if (bannedScrub.removed.length) {
    output = bannedScrub.value;
    repairs.push("banned_phrases_removed");
  }

  // Banned phrases with no inline replacement (e.g. "you won't regret it",
  // "hidden gem") take their whole sentence with them, deleting only the
  // phrase leaves broken grammar.
  const withoutBannedSentences = removeBannedPhraseSentences(output, BANNED_PHRASES);
  if (withoutBannedSentences !== output) {
    output = withoutBannedSentences;
    repairs.push("banned_phrase_sentences_removed");
  }

  const hypeReduced = reduceHype(output);
  if (hypeReduced.adjusted.length) {
    output = hypeReduced.value;
    repairs.push("hype_reduced");
  }

  const dayNormalized = normalizeDayNames(output, resolveSubjectDate(context, output));
  if (dayNormalized.changed && dayNormalized.action) {
    output = dayNormalized.value;
    repairs.push(dayNormalized.action);
  }

  // Proof points are a venue's claims written for Meta: LinkedIn and Pinterest take none.
  const proofPointResult =
    platform === "linkedin" || platform === "pinterest"
      ? { value: output, removedIds: [] as string[], used: null }
      : applyProofPoints({ body: output, platform, context });
  if (proofPointResult.removedIds.length) {
    repairs.push("proof_points_removed");
  }
  if (proofPointResult.used) {
    repairs.push(
      proofPointResult.used.source === "existing" ? "proof_point_preserved" : "proof_point_added",
    );
  }
  output = proofPointResult.value;

  const withoutUrls =
    platform === "instagram"
      ? stripDirectLinkSentences(output)
      : platform !== "linkedin" && containsDirectLink(output)
        ? stripDirectLinks(output)
        : output;
  if (withoutUrls !== output) {
    output = withoutUrls;
    repairs.push("urls_removed");
  }

  if (!contract.allowLinkInBio) {
    // Drop the whole sentence, not just the phrase, deleting "link in our bio"
    // mid-sentence left broken grammar ("Find the to book.").
    const removal = removeSentencesMatching(output, (text) => {
      LINK_IN_BIO_PATTERN.lastIndex = 0;
      return LINK_IN_BIO_PATTERN.test(text);
    });
    LINK_IN_BIO_PATTERN.lastIndex = 0;
    if (removal.removed) {
      output = removal.value;
      repairs.push("link_in_bio_removed");
    }
  }

  // House style bans the em dash, so it is swapped for the comma, colon or
  // sentence break a person would have used rather than failing the copy.
  const dashesReplaced = replaceEmDashes(output);
  if (dashesReplaced !== output) {
    output = dashesReplaced;
    repairs.push("em_dashes_replaced");
  }

  output = normalizePunctuation(output);
  const deduped = collapseRepeatedWords(output);
  if (deduped !== output) {
    output = deduped;
    repairs.push("repetition_trimmed");
  }

  let lines = output
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, "").trim())
    .filter((line) => line.length);

  const { bodyLines, hashtags } = extractHashtags(lines);
  lines = bodyLines;

  if (platform === "instagram" && contract.allowLinkInBio) {
    const hasLinkLine = lines.some((line) => LINK_IN_BIO_PATTERN.test(line));
    LINK_IN_BIO_PATTERN.lastIndex = 0;
    if (!hasLinkLine) {
      lines.push(resolveInstagramLinkLine(context));
      repairs.push("link_in_bio_added");
    }
  }

  if (platform === "facebook") {
    const ctaUrl = getContextString(context, "ctaUrl");
    if (ctaUrl) {
      const ctaLabel = resolveFacebookCtaLabel(context);
      const labelLower = ctaLabel.toLowerCase();
      lines = lines.filter((line) => {
        const trimmed = line.trim();
        if (!trimmed.endsWith(":")) return true;
        return !trimmed.toLowerCase().startsWith(labelLower);
      });
      const expectedLine = `${ctaLabel}: ${ctaUrl}`;
      if (!lines.some((line) => line.includes(ctaUrl))) {
        lines.push(expectedLine);
        repairs.push("facebook_cta_appended");
      }
    }
  }

  const compacted = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  let final = contract.maxWords
    ? enforceWordLimit(
      compacted,
      contract.maxWords,
      contract.allowLinkInBio,
      proofPointResult.used?.text ? [proofPointResult.used.text] : [],
    )
    : compacted;

  if (contract.maxChars && final.length > contract.maxChars) {
    final = final.slice(0, contract.maxChars).trimEnd();
    repairs.push("length_clamped");
  }

  final = removeTrailingEllipses(final);

  if (contract.maxEmojis >= 0) {
    const trimmed = trimEmojis(final, contract.maxEmojis);
    if (trimmed !== final) repairs.push("emojis_trimmed");
    final = trimmed;
  }

  if (contract.maxHashtags === 0) {
    if (hashtags.length) repairs.push("hashtags_removed");
    final = final.replace(HASHTAG_PATTERN, "").replace(/\n{3,}/g, "\n\n").trim();
  } else if (contract.maxHashtags > 0 && hashtags.length) {
    const unique = dedupeHashtags(hashtags).slice(0, contract.maxHashtags);
    const hashtagLine = unique.join(" ");
    final = final ? `${final}\n${hashtagLine}` : hashtagLine;
    repairs.push("hashtags_clamped");
  }

  final = ensureFinalPunctuation(final);

  if (contract.maxChars && final.length > contract.maxChars) {
    final = final.slice(0, contract.maxChars).trimEnd();
    if (!repairs.includes("length_clamped")) {
      repairs.push("length_clamped");
    }
  }

  return { body: final, repairs, proofPoint: proofPointResult.used };
}

export function lintContent({
  body,
  platform,
  placement,
  context,
  advanced,
  scheduledFor,
  businessType,
}: {
  body: string;
  platform: Platform;
  placement: Placement;
  context?: Record<string, unknown> | null;
  advanced?: Partial<InstantPostAdvancedOptions> | null;
  scheduledFor?: Date | null;
  /** brand_profile.business_type; left out means hospitality, so the pub checks apply. */
  businessType?: string | null;
}): LintResult {
  const contract = resolveContract({ platform, placement, advanced, context, scheduledFor });
  const issues: LintIssue[] = [];
  const trimmed = body.trim();
  const withoutHashtags = trimmed.replace(HASHTAG_PATTERN, "").replace(/\s{2,}/g, " ").trim();
  const wordCount = countWords(withoutHashtags);
  const charCount = trimmed.length;
  const hashtags = extractHashtagTokens(trimmed);
  const emojiCount = countEmojis(trimmed);
  const hasLinkInBio = LINK_IN_BIO_PATTERN.test(trimmed);
  LINK_IN_BIO_PATTERN.lastIndex = 0;
  const urls = extractDirectLinks(trimmed);
  const hasUrl = urls.length > 0;

  if (placement === "story" && trimmed.length) {
    const code = "story_caption_present";
    issues.push({ code, message: "Stories must not include captions.", severity: resolveSeverity(code) });
  }

  const blockedTokens = findBlockedTokens(trimmed);
  if (blockedTokens.length) {
    const code = "blocked_tokens";
    issues.push({ code, message: "Blocked tokens detected in output.", severity: resolveSeverity(code) });
  }

  const proofPointLint =
    platform === "linkedin" || platform === "pinterest" ? { issues: [] } : lintProofPoints({ body: trimmed, platform, context });
  for (const issue of proofPointLint.issues) {
    issues.push({ code: issue, message: "Proof point rules were violated.", severity: resolveSeverity(issue) });
  }

  const bannedPhraseHits = detectBannedPhrases(trimmed);
  if (bannedPhraseHits.length) {
    const code = "banned_phrases";
    issues.push({ code, message: "Banned phrases detected in output.", severity: resolveSeverity(code) });
  }

  const allowedClaims = resolveAllowedClaimCodes(context, businessType);
  const claimIssues = detectDisallowedClaims(trimmed, allowedClaims);
  for (const issue of claimIssues) {
    const code = `claim_${issue}`;
    issues.push({ code, message: "Disallowed claim detected for missing field.", severity: resolveSeverity(code) });
  }

  const dayLint = validateDayNames(trimmed, resolveSubjectDates(context), scheduledFor);
  if (!dayLint.pass) {
    const code = "day_name_mismatch";
    issues.push({
      code,
      message: dayLint.unexpected?.length
        ? `Copy mentions ${dayLint.unexpected.join(" and ")}, which matches no date in the brief.`
        : "Day name does not match the scheduled or event date.",
      severity: resolveSeverity(code),
    });
  }

  if (platform !== "instagram" && hasLinkInBio) {
    const code = "link_in_bio_disallowed";
    issues.push({ code, message: "Link-in-bio language is only allowed on Instagram.", severity: resolveSeverity(code) });
  }

  // Stories are image-only and have an intentionally empty body. The
  // Instagram body-content rules (link-in-bio handling, word limit) only
  // make sense for feed captions; applied to a story they would always
  // fire link_in_bio_missing whenever the campaign carries a ctaUrl.
  if (platform === "instagram" && placement === "feed") {
    if (!contract.allowLinkInBio && hasLinkInBio) {
      const code = "link_in_bio_unapproved";
      issues.push({ code, message: "Instagram link-in-bio used without a link.", severity: resolveSeverity(code) });
    }
    if (contract.allowLinkInBio && !hasLinkInBio) {
      const code = "link_in_bio_missing";
      issues.push({ code, message: "Instagram link-in-bio line missing.", severity: resolveSeverity(code) });
    }
    if (contract.maxWords && wordCount > contract.maxWords) {
      const code = "word_limit";
      issues.push({ code, message: "Instagram captions must stay within 80 words.", severity: resolveSeverity(code) });
    }
  }

  if (hasUrl && platform !== "linkedin") {
    const ctaUrl = getContextString(context, "ctaUrl");
    if (platform === "facebook" && ctaUrl) {
      const menuUrl = getContextString(context, "screening_menu_url");
      // The verified menu link is a pub's own page, so only a hospitality brand may carry it.
      const verifiedTournamentMenu = isHospitalityBusiness(businessType)
        && context?.source === "tournament" && context?.screening_sport === "rugby_union"
        && ["https://www.the-anchor.pub/sunday-roast", "https://www.the-anchor.pub/food-menu"].includes(menuUrl ?? "")
        ? menuUrl : null;
      const onlyCta = urls.every((url) => url === ctaUrl || url === verifiedTournamentMenu);
      if (!onlyCta) {
        const code = "url_disallowed";
        issues.push({ code, message: "Only the CTA URL is allowed in Facebook copy.", severity: resolveSeverity(code) });
      }
    } else {
      const code = "url_disallowed";
      issues.push({ code, message: "URLs are not allowed in this channel copy.", severity: resolveSeverity(code) });
    }
  }

  // Stories are image-only and intentionally have an empty body, so body-content
  // checks like "Facebook CTA URL must be appended" don't apply to them.
  if (platform === "facebook" && placement === "feed") {
    const ctaUrl = getContextString(context, "ctaUrl");
    if (ctaUrl && !trimmed.includes(ctaUrl)) {
      const code = "cta_url_missing";
      issues.push({ code, message: "Facebook CTA URL must be appended when provided.", severity: resolveSeverity(code) });
    }
  }

  if (contract.maxHashtags >= 0 && hashtags.length > contract.maxHashtags) {
    const code = "hashtag_limit";
    issues.push({ code, message: "Hashtag count exceeds channel limit.", severity: resolveSeverity(code) });
  }

  if (contract.maxEmojis >= 0 && emojiCount > contract.maxEmojis) {
    const code = "emoji_limit";
    issues.push({ code, message: "Emoji count exceeds channel limit.", severity: resolveSeverity(code) });
  }

  if (contract.maxChars && charCount > contract.maxChars) {
    const code = "char_limit";
    issues.push({ code, message: "Copy exceeds the hard length cap.", severity: resolveSeverity(code) });
  }

  // A warning, not an error: applyChannelRules repairs em dashes rather than
  // rejecting the copy, so this only reports copy that skipped the repair.
  if (containsEmDash(trimmed)) {
    const code = "em_dash";
    issues.push({ code, message: "Em dashes are not allowed in copy.", severity: resolveSeverity(code) });
  }

  if (/\.\.\.+$/.test(trimmed) || /…$/.test(trimmed)) {
    const code = "trailing_ellipsis";
    issues.push({ code, message: "Trailing ellipsis is not allowed.", severity: resolveSeverity(code) });
  }

  if (hasRepeatedWord(trimmed)) {
    const code = "repetition";
    issues.push({ code, message: "Repeated word sequence detected.", severity: resolveSeverity(code) });
  }

  // day_name_mismatch is advisory: a weekday the brief does not mention is often
  // legitimate copy (a Sunday roast plugged in a Saturday event post), so it is
  // reported but must not stop the post being approved or rescheduled.
  const pass = issues.every((issue) => ADVISORY_LINT_CODES.has(issue.code));

  return {
    pass,
    issues,
    metrics: {
      wordCount,
      charCount,
      hashtagCount: hashtags.length,
      emojiCount,
      hasLinkInBio,
      hasUrl,
    },
  };
}

export function removeTrailingEllipses(value: string): string {
  return value.replace(/(\.\.\.|…)+$/g, "").trimEnd();
}

function normalizePunctuation(value: string) {
  // Spaces collapse; line breaks survive. Collapsing all whitespace merged every
  // paragraph into one run-on line before the booking line was appended.
  return value
    .replace(/!{2,}/g, "!")
    .replace(/\?{2,}/g, "?")
    .replace(/\.{2,}/g, ".")
    .replace(/,\./g, ".")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function collapseRepeatedWords(value: string) {
  return value.replace(/\b(\w+)(\s+\1){2,}\b/gi, "$1");
}

function extractHashtags(lines: string[]) {
  const bodyLines: string[] = [];
  const hashtags: string[] = [];

  for (const line of lines) {
    const found = line.match(HASHTAG_PATTERN) ?? [];
    if (found.length) {
      hashtags.push(...found.map((tag) => tag.trim()));
    }
    const cleaned = line.replace(HASHTAG_PATTERN, "").replace(/\s{2,}/g, " ").trim();
    if (cleaned.length) {
      bodyLines.push(cleaned);
    }
  }

  return { bodyLines, hashtags };
}

function extractHashtagTokens(value: string) {
  return value.match(HASHTAG_PATTERN) ?? [];
}

function dedupeHashtags(tags: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of tags) {
    const normalized = tag.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(tag);
  }
  return result;
}

function trimEmojis(value: string, limit: number) {
  if (limit <= 0) {
    return value.replace(EMOJI_PATTERN, "");
  }
  let count = 0;
  return value.replace(EMOJI_PATTERN, (match) => {
    count += 1;
    return count <= limit ? match : "";
  });
}

function enforceWordLimit(
  value: string,
  limit: number,
  hasLinkLine: boolean,
  protectedLines: string[] = [],
) {
  const lines = value.split("\n");
  const linkIndex = hasLinkLine
    ? lines.findIndex((line) => LINK_IN_BIO_PATTERN.test(line))
    : -1;
  LINK_IN_BIO_PATTERN.lastIndex = 0;
  const linkLine = linkIndex >= 0 ? lines[linkIndex] : null;

  const normalizedProtected = protectedLines
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean);
  const protectedSet = new Set(normalizedProtected);
  const protectedActual: string[] = [];
  const bodyLines: string[] = [];

  lines.forEach((line, index) => {
    if (linkIndex === index) return;
    const normalized = line.trim().toLowerCase();
    if (protectedSet.has(normalized)) {
      protectedActual.push(line);
      return;
    }
    bodyLines.push(line);
  });

  const protectedWordCount = protectedActual.reduce((sum, line) => sum + countWords(line), 0)
    + (linkLine ? countWords(linkLine) : 0);
  const maxWords = Math.max(limit - protectedWordCount, 0);

  const trimmedBody: string[] = [];
  let remaining = maxWords;

  for (const line of bodyLines) {
    const words = countWords(line);
    if (!words) {
      if (trimmedBody.length) trimmedBody.push("");
      continue;
    }
    if (words <= remaining) {
      trimmedBody.push(line);
      remaining -= words;
      continue;
    }
    if (remaining > 0) {
      const trimmedLine = trimLineToWords(line, remaining);
      if (trimmedLine.length) trimmedBody.push(trimmedLine);
    }
    remaining = 0;
    break;
  }

  const cleanedBody = trimmedBody.filter((line, index) => {
    if (line.trim().length) return true;
    return index > 0 && index < trimmedBody.length - 1;
  });

  const finalLines = [
    ...cleanedBody,
    ...protectedActual,
    ...(linkLine ? [linkLine] : []),
  ];
  return finalLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function ensureFinalPunctuation(value: string) {
  const lines = value.split("\n").map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return value;
  const last = lines.length - 1;
  // A closing hashtag line or link is left alone: a full stop after a link
  // ("...#fixture-123.") becomes part of the address on some platforms.
  if (lines[last].startsWith("#") || /https?:\/\/\S+$/i.test(lines[last])) {
    return lines.join("\n");
  }
  if (!/[.!?]$/.test(lines[last])) {
    lines[last] = `${lines[last]}.`;
  }
  return lines.join("\n");
}

/**
 * The one structured date a weekday mention most likely refers to.
 *
 * Deliberately excludes the publish date. A post's own publish day is not its
 * subject: "live music Saturday" scheduled for a Tuesday must not be rewritten
 * to "live music Tuesday", which is what happened when scheduledFor was used as
 * a fallback here.
 */
function resolveSubjectDate(
  context?: Record<string, unknown> | null,
  body?: string,
) {
  const eventStart = parseIsoDate(getContextString(context, "eventStart"));
  if (eventStart) return eventStart;
  const occurrenceDate = parseIsoDate(getContextString(context, "occurrenceDate"));
  if (occurrenceDate) return occurrenceDate;
  const promotionStart = parseIsoDate(getContextString(context, "promotionStart"));
  const promotionEnd = parseIsoDate(getContextString(context, "promotionEnd"));
  if (promotionStart || promotionEnd) {
    const lower = body?.toLowerCase() ?? "";
    const referencesEnd = /(end|ends|ending|until|last chance|final|wraps|closing)/.test(lower);
    if (referencesEnd && promotionEnd) return promotionEnd;
    if (promotionStart) return promotionStart;
    if (promotionEnd) return promotionEnd;
  }
  return null;
}

/** Every structured date a weekday in the copy could legitimately be naming. */
function resolveSubjectDates(context?: Record<string, unknown> | null): Date[] {
  const keys = ["eventStart", "occurrenceDate", "promotionStart", "promotionEnd"];
  const dates: Date[] = [];
  for (const key of keys) {
    const parsed = parseIsoDate(getContextString(context, key));
    if (parsed) dates.push(parsed);
  }
  return dates;
}

function parseIsoDate(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Correct a mistaken weekday, but never delete one.
 *
 * The previous implementation deleted every weekday token whenever the copy
 * mentioned two different days, or whenever it had no reference date. That
 * turned "Join us Saturday. Sunday roast follows." into "Join us . roast
 * follows." and shipped it. Deletion is never the right repair: a pub post that
 * legitimately names two days (the event and the roast that follows it) is
 * correct copy, and a body with no reference date cannot be judged at all.
 *
 * Replacement survives for the one case where the correction is well founded:
 * exactly one weekday in the whole body, and it disagrees with the structured
 * event date. There, the mention is almost certainly the event itself. It also
 * keeps copy that today gets auto-repaired from newly failing the day-name lint.
 */
function normalizeDayNames(value: string, referenceDate: Date | null) {
  const matches = Array.from(value.matchAll(DAY_PATTERN)).map((match) => match[0]);
  if (!matches.length) return { value, changed: false };

  // Nothing to judge against: leave the owner's words alone.
  if (!referenceDate) return { value, changed: false };

  const computed = formatDayName(referenceDate);
  const computedLower = computed.toLowerCase();
  const unique = new Set(matches.map((m) => m.toLowerCase()));

  // Two or more distinct days: we cannot tell which one names the event, so we
  // must not touch either. The lint reports it instead.
  if (unique.size !== 1) return { value, changed: false };

  const current = [...unique][0];
  if (current === computedLower) return { value, changed: false };

  const replaced = value.replace(DAY_PATTERN, computed);
  return { value: replaced, changed: true, action: "day_name_replaced" as const };
}

const DAY_ABBREVIATIONS: Record<string, string> = {
  mon: "monday",
  tue: "tuesday",
  tues: "tuesday",
  wed: "wednesday",
  thu: "thursday",
  thur: "thursday",
  thurs: "thursday",
  fri: "friday",
  sat: "saturday",
  sun: "sunday",
};

function canonicalDayName(token: string): string {
  const lower = token.toLowerCase();
  return DAY_ABBREVIATIONS[lower] ?? lower;
}

/**
 * Report weekday mentions that match no date the brief actually supplies.
 *
 * Checks against the full set of structured dates plus the publish day, rather
 * than one reference date, so copy that legitimately names two days ("quiz
 * Saturday, roast Sunday") is no longer reported. With no structured date there
 * is nothing to contradict, so nothing is reported: this judges copy against
 * supplied facts, it does not verify free text.
 */
function validateDayNames(
  value: string,
  subjectDates: Date[],
  scheduledFor?: Date | null,
): { pass: boolean; unexpected?: string[] } {
  const matches = Array.from(value.matchAll(DAY_PATTERN)).map((match) => match[0]);
  if (!matches.length) return { pass: true };
  if (!subjectDates.length) return { pass: true };

  const legitimate = new Set(subjectDates.map((date) => formatDayName(date).toLowerCase()));
  if (scheduledFor instanceof Date && !Number.isNaN(scheduledFor.getTime())) {
    legitimate.add(formatDayName(scheduledFor).toLowerCase());
  }

  const unexpected = [...new Set(matches.map(canonicalDayName))].filter(
    (day) => !legitimate.has(day),
  );
  if (!unexpected.length) return { pass: true };
  return { pass: false, unexpected };
}

function formatDayName(date: Date) {
  return DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE })
    .setLocale("en-GB")
    .toFormat("cccc");
}

/**
 * Tidy the fragment left when a disallowed claim is deleted from a body that was
 * a single sentence, drop an orphaned leading connective/punctuation
 * (", so book early." -> "Book early.") rather than shipping a broken fragment.
 */
function cleanClaimFragment(value: string): string {
  const trimmed = value
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;:.–—-]*(?:so|and|but|then|because)\b[\s,]*/i, "")
    .replace(/^[\s,;:.–—-]+/, "")
    .trim();
  return trimmed.replace(/^([a-z])/, (m) => m.toUpperCase());
}

function stripDisallowedClaims(value: string, allowedCodes: string[] = []) {
  const allowed = new Set(allowedCodes);
  let output = value;
  const removedCodes: string[] = [];
  for (const rule of CLAIM_PATTERNS) {
    if (allowed.has(rule.code)) continue;
    rule.pattern.lastIndex = 0;
    if (!rule.pattern.test(output)) {
      rule.pattern.lastIndex = 0;
      continue;
    }
    rule.pattern.lastIndex = 0;
    // Unverified claims usually sit mid-sentence ("Spaces are limited, so book
    // early"), deleting the phrase alone leaves fragments, so the whole
    // sentence goes. Fall back to phrase deletion if that would empty the copy.
    const removal = removeSentencesMatching(output, (text) => {
      rule.pattern.lastIndex = 0;
      return rule.pattern.test(text);
    });
    rule.pattern.lastIndex = 0;
    output = removal.value.length
      ? removal.value
      : cleanClaimFragment(output.replace(rule.pattern, ""));
    rule.pattern.lastIndex = 0;
    removedCodes.push(rule.code);
  }
  return { value: output.replace(/\s{2,}/g, " ").trim(), removedCodes };
}

function detectDisallowedClaims(value: string, allowedCodes: string[] = []) {
  const allowed = new Set(allowedCodes);
  const hits = new Set<string>();
  for (const rule of CLAIM_PATTERNS) {
    if (allowed.has(rule.code)) continue;
    if (rule.pattern.test(value)) {
      hits.add(rule.code);
    }
    rule.pattern.lastIndex = 0;
  }
  return [...hits];
}

function findBlockedTokens(value: string) {
  const hits: string[] = [];
  const lowered = value.toLowerCase();
  for (const token of BLOCKED_WORDS) {
    if (new RegExp(`\\b${escapeRegExp(token)}\\b`, "i").test(lowered)) {
      hits.push(token);
    }
  }
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(value)) {
      hits.push(pattern.source);
    }
    pattern.lastIndex = 0;
  }
  return hits;
}

function stripBlockedTokens(value: string) {
  let output = value;
  for (const token of BLOCKED_WORDS) {
    const pattern = new RegExp(`\\b${escapeRegExp(token)}\\b`, "gi");
    output = output.replace(pattern, "");
  }
  for (const pattern of BLOCKED_PATTERNS) {
    output = output.replace(pattern, "");
  }
  return output.replace(/\s{2,}/g, " ").trim();
}

function hasRepeatedWord(value: string) {
  const tokens = value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  for (let i = 0; i < tokens.length - 2; i += 1) {
    if (tokens[i] && tokens[i] === tokens[i + 1] && tokens[i] === tokens[i + 2]) {
      return true;
    }
  }
  return false;
}

function countWords(value: string) {
  if (!value) return 0;
  return value.trim().split(/\s+/).filter(Boolean).length;
}

function countEmojis(value: string) {
  if (!value) return 0;
  return value.match(EMOJI_PATTERN)?.length ?? 0;
}

function trimLineToWords(line: string, limit: number) {
  if (limit <= 0) return "";
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  return tokens.slice(0, Math.min(limit, tokens.length)).join(" ");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getContextString(context: Record<string, unknown> | null | undefined, key: string) {
  if (!context) return null;
  const candidate = context[key];
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  return trimmed.length ? trimmed : null;
}

/**
 * Instagram captions keep the 80-word house limit. A deterministic list post,
 * such as a rugby match-day round-up (tasks/SPEC-rugby-match-posts.md), may set
 * caption_word_limit to allow more, up to 300 words, so its fixture list and
 * opening-time notes are never cut.
 */
function resolveCaptionWordLimit(context: Record<string, unknown> | null | undefined): number {
  const value = context?.caption_word_limit;
  return typeof value === "number" && Number.isInteger(value) && value > 80 && value <= 300 ? value : 80;
}

function getContextStringArray(context: Record<string, unknown> | null | undefined, key: string) {
  if (!context) return [];
  const value = context[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/**
 * Claim checks this post is excused. Kitchen and food-service times are a venue's
 * checks: a general business's copy is never cut for them.
 */
function resolveAllowedClaimCodes(context?: Record<string, unknown> | null, businessType?: string | null) {
  const venueOnly = isHospitalityBusiness(businessType) ? [] : ["food_time"];
  return [...venueOnly, ...resolveProofPointClaimCodes(context)];
}

function resolveProofPointClaimCodes(context?: Record<string, unknown> | null) {
  const mode = getContextString(context, "proofPointMode");
  if (!mode || mode === "off") return [];
  const selected = getContextStringArray(context, "proofPointsSelected");
  const intentTags = getContextStringArray(context, "proofPointIntentTags");
  const allowsFamily = selected.includes("family-friendly") || intentTags.includes("family");
  return allowsFamily ? ["age"] : [];
}

function resolveFacebookCtaLabel(context: Record<string, unknown> | null | undefined) {
  const label = getContextString(context, "ctaLabel");
  return label ?? "Learn more";
}

function resolveInstagramLinkLine(context: Record<string, unknown> | null | undefined) {
  const label = getContextString(context, "ctaLabel");
  if (!label) return "See the link in our bio for details.";
  const trimmed = label.trim().replace(/[.!?…]+$/g, "");
  if (!trimmed.length) return "See the link in our bio for details.";
  return `${trimmed} via the link in our bio.`;
}
