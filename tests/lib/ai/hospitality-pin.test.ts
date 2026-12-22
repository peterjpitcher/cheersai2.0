/**
 * Pins what a hospitality brand gets today, character for character
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 1). The snapshots were
 * captured from the code before the wording became brand-aware: if one changes,
 * The Anchor's output has changed, so do not update it without meaning to.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyChannelRules, lintContent } from "@/lib/ai/content-rules";
import { generatePlatformCopy } from "@/lib/ai/generate";
import { buildPillarNudge, inferContentPillar } from "@/lib/ai/pillars";
import { buildInstantPostPrompt, buildSystemPrompt } from "@/lib/ai/prompts";
import { toBrandProfile, writeCopy } from "@/lib/ai/write-copy";
import type { InstantPostInput } from "@/lib/create/schema";
import type { ContentBrief } from "@/features/create/schemas/content-schemas";

vi.mock("@/lib/ai/generate", () => ({ generatePlatformCopy: vi.fn() }));

/** NULL is how The Anchor is stored; "pub" is how sign-up stores a pub. */
const TYPES: Array<[string, string | null]> = [["unset", null], ["pub", "pub"]];

const brandFor = (type: string | null) =>
  toBrandProfile({
    business_type: type,
    key_phrases: ["good food and a warm welcome", "book a table"],
    default_hashtags: ["#cheers", "#publife"],
    default_emojis: ["🍺"],
    instagram_signature: "See you at the bar",
    facebook_signature: "See you at the bar",
  });

const input: InstantPostInput = {
  title: "Sunday Roast Special",
  prompt: "We are serving a classic Sunday roast with all the trimmings.",
  publishMode: "now",
  scheduledFor: undefined,
  platforms: ["facebook"],
  media: [],
  ctaUrl: "https://example.com/book",
  linkInBioUrl: undefined,
  toneAdjust: "default",
  lengthPreference: "detailed",
  includeHashtags: true,
  includeEmojis: true,
  ctaStyle: "direct",
  placement: "feed",
  proofPointMode: "off",
  proofPointsSelected: [],
  proofPointIntentTags: [],
};

const brief = {
  contentType: "event",
  title: "Quiz Night",
  prompt: "Teams of six, food from 5pm.",
  platforms: ["facebook", "instagram"],
  tone: "friendly_warm",
  lengthPreference: "standard",
  includeHashtags: true,
  includeEmojis: true,
  ctaStyle: "default",
  placements: ["feed"],
  proofPoints: [],
  ctaLinks: { facebook: "https://example.com/book", instagram: "https://example.com/book" },
  eventName: "Quiz Night",
  eventDate: "2026-11-18",
  eventTime: "19:00",
  venue: "The Anchor",
} as unknown as ContentBrief;

const reply = {
  facebook: { body: "Teams of six this Wednesday.", cta_text: "Book now", hashtags: ["#QuizNight"] },
  instagram: { body: "Teams of six this Wednesday.", hashtags: ["#QuizNight"], link_in_bio_line: "Save a table." },
};

describe("hospitality wording is unchanged", () => {
  beforeEach(() => {
    vi.mocked(generatePlatformCopy).mockReset();
    vi.mocked(generatePlatformCopy).mockResolvedValue(reply);
  });

  it.each(TYPES)("quick-post prompt, business type %s", (_label, type) => {
    for (const platform of ["facebook", "instagram"] as const) {
      for (const venueName of ["The Anchor", undefined]) {
        expect(buildInstantPostPrompt({ brand: brandFor(type), input, platform, venueName })).toMatchSnapshot();
      }
    }
    expect(buildInstantPostPrompt({ brand: brandFor(type), input: { ...input, ctaUrl: undefined }, platform: "facebook" })).toMatchSnapshot();
  });

  it.each(TYPES)("system prompt, business type %s", (_label, type) => {
    for (const contentType of ["instant_post", "story", "event", "promotion", "weekly_recurring"] as const) {
      expect(buildSystemPrompt(contentType, "friendly_warm", undefined, brandFor(type))).toMatchSnapshot();
    }
  });

  it.each(TYPES)("prompts and finished copy through writeCopy, business type %s", async (_label, type) => {
    const result = await writeCopy({ brief, brand: brandFor(type), accountId: "account-1", scheduledAt: "2026-11-16T09:00:00Z" });
    expect(vi.mocked(generatePlatformCopy).mock.calls).toMatchSnapshot();
    expect(result.processed.copy).toMatchSnapshot();
  });

  it.each(TYPES)("booking line fallback on a post that is not an event, business type %s", async (_label, type) => {
    const instant = { ...brief, contentType: "instant_post", title: "Sunday lunch", prompt: "Lunch is on." } as unknown as ContentBrief;
    const result = await writeCopy({ brief: instant, brand: brandFor(type), accountId: "account-1", scheduledAt: "2026-11-16T09:00:00Z" });
    expect(vi.mocked(generatePlatformCopy).mock.calls).toMatchSnapshot();
    expect(result.processed.copy).toMatchSnapshot();
  });

  it("content pillars and nudges", () => {
    const titles = ["Sunday Roast Special", "Quiz Night", "Christmas Party", "Our regulars", "New starter", "Nothing matching", ""];
    expect(titles.map((title) => inferContentPillar(title, ""))).toMatchSnapshot();
    expect(buildPillarNudge("food_drink", ["food_drink", "food_drink"])).toMatchSnapshot();
    expect(buildPillarNudge("events", ["events", "events"])).toMatchSnapshot();
  });

  it("content rules on food times and the verified menu link", () => {
    const body = "Food served from 12pm. The kitchen open until 9pm today. Serving lunch from noon. See you soon.";
    expect(applyChannelRules({ body, platform: "facebook", placement: "feed" })).toMatchSnapshot();
    expect(lintContent({ body, platform: "facebook", placement: "feed" })).toMatchSnapshot();
    const context = {
      source: "tournament",
      screening_sport: "rugby_union",
      screening_menu_url: "https://www.the-anchor.pub/sunday-roast",
      ctaUrl: "https://www.the-anchor.pub/book-table",
    };
    expect(
      lintContent({
        body: "Menu: https://www.the-anchor.pub/sunday-roast Book: https://www.the-anchor.pub/book-table",
        platform: "facebook",
        placement: "feed",
        context,
      }),
    ).toMatchSnapshot();
  });
});
