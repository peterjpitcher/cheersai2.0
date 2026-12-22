import { z } from "zod";

import { isHospitalityBusiness } from "@/lib/ai/business-type";

export const CONTENT_PILLARS = {
  food_drink: {
    label: "Food & Drink",
    keywords: [
      "food", "menu", "dish", "burger", "roast", "kitchen", "chef",
      "drink", "pint", "cocktail", "wine", "beer", "lunch", "dinner", "breakfast",
    ],
  },
  events: {
    label: "Events & Entertainment",
    keywords: [
      "event", "quiz", "music", "live", "band", "karaoke", "sport",
      "match", "screening", "bingo", "comedy", "dj",
    ],
  },
  people: {
    label: "People & Community",
    keywords: [
      "staff", "team", "manager", "barman", "new starter",
      "anniversary", "charity", "community",
    ],
  },
  behind_scenes: {
    label: "Behind the Scenes",
    keywords: [
      "behind the scenes", "prep", "setup", "delivery",
      "morning", "before we open", "getting ready",
    ],
  },
  customer_love: {
    label: "Customer Love",
    keywords: [
      "review", "favourite", "popular", "most-requested",
      "regulars", "feedback", "thank you",
    ],
  },
  seasonal: {
    label: "Seasonal & Holidays",
    keywords: [
      "christmas", "easter", "bank holiday", "summer", "winter",
      "spring", "autumn", "halloween", "valentine",
      "mother's day", "father's day", "new year",
    ],
  },
} as const;

export type ContentPillar = keyof typeof CONTENT_PILLARS;

export const CONTENT_PILLAR_KEYS = Object.keys(CONTENT_PILLARS) as ContentPillar[];

/** Zod enum for application-layer validation before DB write. */
export const contentPillarSchema = z.enum([
  "food_drink",
  "events",
  "people",
  "behind_scenes",
  "customer_love",
  "seasonal",
]);

/**
 * Pre-compiled regex per pillar. Each pattern uses word-boundary anchors
 * to prevent partial matches (e.g. "sun" must not match "Sunday").
 * Multi-word phrases come before single words in the alternation so they
 * match first (regex alternation is left-to-right).
 */
function compilePatterns(
  keywordsFor: (key: ContentPillar) => readonly string[],
): Partial<Record<ContentPillar, RegExp>> {
  const result: Partial<Record<ContentPillar, RegExp>> = {};
  for (const key of CONTENT_PILLAR_KEYS) {
    const kws = keywordsFor(key);
    // An empty list would compile to a pattern that matches every word boundary.
    if (!kws.length) continue;
    // Sort longest-first so multi-word phrases get priority in alternation
    const sorted = [...kws].sort((a, b) => b.length - a.length);
    const escaped = sorted.map((kw) =>
      kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    );
    result[key] = new RegExp(`\\b(?:${escaped.join("|")})\\b`, "gi");
  }
  return result;
}

const PILLAR_PATTERNS = compilePatterns((key) => CONTENT_PILLARS[key].keywords);

/**
 * A general business keeps the same six stored values (content_items has a CHECK
 * on them, so a new one would need a migration) but is never scored on pub words:
 * no food and drink, and only "event" counts as an event ("live" would catch
 * "our new site is live").
 */
const GENERAL_PILLAR_PATTERNS = compilePatterns((key) => {
  if (key === "food_drink") return [];
  if (key === "events") return ["event"];
  return CONTENT_PILLARS[key].keywords.filter((keyword) => keyword !== "barman");
});

/** The most neutral of the six for a general business: how the work gets done. */
const GENERAL_DEFAULT_PILLAR: ContentPillar = "behind_scenes";

/** Tie-break order: events > seasonal > customer_love > behind_scenes > people > food_drink */
const TIE_BREAK_ORDER: ContentPillar[] = [
  "events",
  "seasonal",
  "customer_love",
  "behind_scenes",
  "people",
  "food_drink",
];

/**
 * Infer the content pillar from the post title and prompt.
 * Uses score-based matching, pillar with the most keyword hits wins.
 * Ties broken by TIE_BREAK_ORDER. Default: food_drink, or behind_scenes for a
 * brand that is not a hospitality venue.
 */
export function inferContentPillar(title: string, prompt: string, businessType?: string | null): ContentPillar {
  const hospitality = isHospitalityBusiness(businessType);
  const fallback: ContentPillar = hospitality ? "food_drink" : GENERAL_DEFAULT_PILLAR;
  const patterns = hospitality ? PILLAR_PATTERNS : GENERAL_PILLAR_PATTERNS;
  const text = `${title} ${prompt}`.toLowerCase();
  if (!text.trim()) return fallback;

  const scores: Record<ContentPillar, number> = {
    food_drink: 0,
    events: 0,
    people: 0,
    behind_scenes: 0,
    customer_love: 0,
    seasonal: 0,
  };

  for (const key of CONTENT_PILLAR_KEYS) {
    const pattern = patterns[key];
    if (!pattern) continue;
    const matches = text.match(pattern);
    pattern.lastIndex = 0;
    scores[key] = matches?.length ?? 0;
  }

  let best: ContentPillar = fallback;
  let bestScore = 0;

  for (const key of TIE_BREAK_ORDER) {
    if (scores[key] > bestScore) {
      best = key;
      bestScore = scores[key];
    }
  }

  return best;
}

/**
 * Build a pillar nudge string if the inferred pillar matches the most recent 2
 * entries in recentPillars. Advisory only, the AI may still write to the
 * inferred pillar if the brief demands it.
 *
 * Returns null if no nudge is needed.
 */
export function buildPillarNudge(
  inferredPillar: ContentPillar,
  recentPillars: string[],
  businessType?: string | null,
): string | null {
  const validRecent = recentPillars.filter(
    (p): p is ContentPillar => p in CONTENT_PILLARS,
  );
  const lastTwo = validRecent.slice(-2);

  if (lastTwo.length < 2) return null;
  if (!lastTwo.every((p) => p === inferredPillar)) return null;

  // Suggest 2 alternative pillars
  const hospitality = isHospitalityBusiness(businessType);
  const alternatives = CONTENT_PILLAR_KEYS.filter(
    (k) => k !== inferredPillar && (hospitality || k !== "food_drink"),
  ).slice(0, 2);
  const altLabels = alternatives.map((k) => CONTENT_PILLARS[k].label);

  return `Recent posts have focused on ${CONTENT_PILLARS[inferredPillar].label}. If possible, try a different angle, e.g., frame this from the ${altLabels.join(" or ")} perspective.`;
}

/**
 * Get the human-readable label for a pillar.
 */
export function getPillarLabel(pillar: ContentPillar): string {
  return CONTENT_PILLARS[pillar].label;
}
