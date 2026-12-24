import { describe, it, expect } from "vitest";

import {
  buildSpreadEvenlySlots,
  type SpreadConfig,
} from "@/lib/scheduling/spread";
import { buildInstantPostPrompt } from "@/lib/ai/prompts";
import { formatFriendlyTime, formatFriendlyTimeFromZoned } from "@/lib/utils/date";
import { DateTime } from "luxon";

/**
 * Integration smoke test: verifies the smart scheduling and copy intelligence
 * features work together end-to-end in a realistic campaign creation flow.
 */

// --- Test fixtures ---

function makeBrandProfile() {
  return {
    toneFormal: 0.4,
    tonePlayful: 0.6,
    keyPhrases: ["proper pub grub"],
    bannedTopics: ["politics"],
    bannedPhrases: ["limited time only"],
    defaultHashtags: ["#TheAnchor", "#PubLife"],
    defaultEmojis: ["🍺", "🎉"],
    facebookSignature: "-- The Anchor Team",
    instagramSignature: null,
  };
}

function makeInstantPostInput(overrides?: Record<string, unknown>) {
  return {
    title: "Sunday roast with live music",
    prompt: "Promote our Sunday roast with live acoustic music from 2pm",
    includeHashtags: true,
    includeEmojis: true,
    toneAdjust: null,
    lengthPreference: null,
    ctaStyle: "direct",
    media: [],
    linkInBioUrl: null,
    ctaUrl: null,
    ...overrides,
  };
}

// --- 3. Spread-Evenly Scheduling ---

describe("Spread-evenly scheduling", () => {
  // The scheduler does its day arithmetic in the venue timezone, so fixtures and
  // assertions are anchored there. Using `new Date(y, m, d)` and `getDate()` read
  // the process timezone instead, which made these tests pass under Europe/London
  // and fail under UTC, the zone the serverless runtime actually uses.
  const VENUE_TZ = "Europe/London";
  const venueDate = (year: number, month: number, day: number): Date =>
    DateTime.fromObject({ year, month, day }, { zone: VENUE_TZ }).toJSDate();
  const venueDayOfMonth = (d: Date): number =>
    DateTime.fromJSDate(d, { zone: VENUE_TZ }).day;
  const venueDayKey = (d: Date): string =>
    DateTime.fromJSDate(d, { zone: VENUE_TZ }).toFormat("yyyy-MM-dd");

  it("distributes posts across empty days in a week", () => {
    const config: SpreadConfig = {
      postsPerWeek: 3,
      platforms: ["facebook", "instagram"],
      staggerPlatforms: true,
      windowStart: venueDate(2026, 4, 6), // Monday 6 Apr 2026
      windowEnd: venueDate(2026, 4, 12),  // Sunday 12 Apr 2026
    };

    const slots = buildSpreadEvenlySlots(config, []);

    // Should create 3 slots total (postsPerWeek = 3)
    expect(slots).toHaveLength(3);

    // All slots should fall on a day inside the window, compared as venue days
    // rather than raw instants: a slot sits at the start of its venue day, which
    // can precede the window's own instant once the zones differ.
    for (const slot of slots) {
      expect(venueDayKey(slot.date) >= venueDayKey(config.windowStart)).toBe(true);
      expect(venueDayKey(slot.date) <= venueDayKey(config.windowEnd)).toBe(true);
    }

    // With staggering, platforms should be on different days where possible
    const days = new Set(slots.map((s) => venueDayKey(s.date)));
    expect(days.size).toBeGreaterThanOrEqual(2);
  });

  it("avoids days that already have content", () => {
    const config: SpreadConfig = {
      postsPerWeek: 1,
      platforms: ["facebook"],
      staggerPlatforms: false,
      windowStart: venueDate(2026, 4, 6),
      windowEnd: venueDate(2026, 4, 12),
    };

    const existingPosts = [
      { scheduledFor: venueDate(2026, 4, 6), platform: "facebook", placement: "feed" },
      { scheduledFor: venueDate(2026, 4, 7), platform: "facebook", placement: "feed" },
    ];

    const slots = buildSpreadEvenlySlots(config, existingPosts);
    expect(slots).toHaveLength(1);

    // Should not pick Monday (6th) or Tuesday (7th) since they already have posts
    const chosenDay = venueDayOfMonth(slots[0]!.date);
    expect(chosenDay).not.toBe(6);
    expect(chosenDay).not.toBe(7);
  });
});

// --- 4. Prompt Builder with Copy Intelligence ---

describe("Prompt builder includes copy intelligence context", () => {
  it("includes hook instruction in prompt adjustments", () => {
    const brand = makeBrandProfile();
    const input = makeInstantPostInput();

    const { user } = buildInstantPostPrompt({
      brand: brand as never,
      input: input as never,
      platform: "facebook",
      scheduledFor: new Date(2026, 3, 12, 12, 0),
      context: {
        hookStrategy: "question",
        hookInstruction: "Open with a question that invites a response from the reader.",
      },
    });

    expect(user).toContain("Hook style:");
    expect(user).toContain("Open with a question");
  });

  it("includes pillar nudge when provided in context", () => {
    const brand = makeBrandProfile();
    const input = makeInstantPostInput();

    const pillarNudge = "Your last two posts were about Food & Drink. Try another angle.";

    const { user } = buildInstantPostPrompt({
      brand: brand as never,
      input: input as never,
      platform: "instagram",
      context: {
        pillarNudge,
      },
    });

    expect(user).toContain("Content angle advisory:");
    expect(user).toContain("Food & Drink");
  });

  it("includes temporal proximity tone cue", () => {
    const brand = makeBrandProfile();
    const input = makeInstantPostInput();

    const { user } = buildInstantPostPrompt({
      brand: brand as never,
      input: input as never,
      platform: "facebook",
      context: {
        temporalProximity: "This event is happening today — use urgent, present-tense language.",
      },
    });

    expect(user).toContain("Timing tone:");
    expect(user).toContain("happening today");
  });

  it("includes platform-specific guidance for each platform", () => {
    const brand = makeBrandProfile();
    const input = makeInstantPostInput();

    const fbResult = buildInstantPostPrompt({
      brand: brand as never,
      input: input as never,
      platform: "facebook",
    });
    expect(fbResult.user).toContain("Platform guidance:");
    expect(fbResult.user).toContain("concise");

    const igResult = buildInstantPostPrompt({
      brand: brand as never,
      input: input as never,
      platform: "instagram",
    });
    expect(igResult.user).toContain("first line must stop the scroll");
  });
});

// --- 5. Date Formatting Utilities ---

describe("Date formatting utilities", () => {
  it("formatFriendlyTime converts Date to 12-hour string", () => {
    // 6pm on a date in Europe/London
    const date = new Date(Date.UTC(2026, 3, 10, 17, 0, 0)); // 17:00 UTC = 18:00 BST
    const result = formatFriendlyTime(date);
    expect(result).toBe("6pm");
  });

  it("formatFriendlyTimeFromZoned handles minutes", () => {
    const zoned = DateTime.fromObject(
      { hour: 13, minute: 30 },
      { zone: "Europe/London" },
    );
    const result = formatFriendlyTimeFromZoned(zoned);
    expect(result).toBe("1:30pm");
  });

  it("formatFriendlyTimeFromZoned handles midnight", () => {
    const zoned = DateTime.fromObject(
      { hour: 0, minute: 0 },
      { zone: "Europe/London" },
    );
    const result = formatFriendlyTimeFromZoned(zoned);
    expect(result).toBe("12am");
  });
});
