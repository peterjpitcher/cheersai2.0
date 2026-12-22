import { beforeEach, describe, expect, it, vi } from "vitest";

import { nameEventInBookingLine } from "@/lib/ai/booking-line";
import { isHospitalityBusiness } from "@/lib/ai/business-type";
import { applyChannelRules, lintContent } from "@/lib/ai/content-rules";
import { generatePlatformCopy } from "@/lib/ai/generate";
import { buildPillarNudge, inferContentPillar } from "@/lib/ai/pillars";
import { buildInstantPostPrompt, buildSystemPrompt } from "@/lib/ai/prompts";
import { SLOT_JOBS } from "@/lib/ai/slot-jobs";
import { toBrandProfile, writeCopy } from "@/lib/ai/write-copy";
import type { InstantPostInput } from "@/lib/create/schema";
import { VENUE_TYPES } from "@/lib/signup/venue-form";
import type { ContentBrief } from "@/features/create/schemas/content-schemas";

vi.mock("@/lib/ai/generate", () => ({ generatePlatformCopy: vi.fn() }));

const SOFTWARE = "websites and applications company";
const PLANNERS = "a stationery and planner guide website";

/** Words that would show a general business being written for as a pub. */
const PUB_WORDING =
  /\b(?:pubs?|venues?|roasts?|kitchen|garden|red lion|guests?|landlord|a regular|reserve your table|book a table|bingo|quiz|food service)\b/i;

describe("isHospitalityBusiness", () => {
  it.each([null, undefined, "", "   "])("treats an unset type (%j) as hospitality", (type) => {
    expect(isHospitalityBusiness(type)).toBe(true);
  });

  it.each(VENUE_TYPES.map((type) => type.stored))("treats the sign-up type %s as hospitality", (type) => {
    expect(isHospitalityBusiness(type)).toBe(true);
  });

  it.each(["Village Pub", "BAR and kitchen", "Café", "Cafe\u0301", "country inn", "hotel/restaurant", "micro-brewery"])(
    "recognises %s",
    (type) => {
      expect(isHospitalityBusiness(type)).toBe(true);
    },
  );

  it.each([SOFTWARE, PLANNERS, "public relations agency", "barber", "dinner lady recruitment", "software for pubs"])(
    "treats %s as a general business",
    (type) => {
      expect(isHospitalityBusiness(type)).toBe(false);
    },
  );
});

const input: InstantPostInput = {
  title: "New guide",
  prompt: "Our guide to weekly planners is out.",
  publishMode: "now",
  scheduledFor: undefined,
  platforms: ["facebook"],
  media: [],
  ctaUrl: "https://example.com/guide",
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

const brandFor = (type: string) => toBrandProfile({ business_type: type });

describe("a general business", () => {
  it.each([SOFTWARE, PLANNERS])("gets a quick-post prompt with no pub wording (%s)", (type) => {
    for (const platform of ["facebook", "instagram"] as const) {
      for (const ctaUrl of ["https://example.com/guide", undefined]) {
        for (const venueName of ["Plan and Organise", undefined]) {
          const { system, user } = buildInstantPostPrompt({
            brand: brandFor(type),
            input: { ...input, ctaUrl },
            platform,
            venueName,
          });
          expect(`${system}\n${user}`).not.toMatch(PUB_WORDING);
          expect(system).toContain(`Business type: ${type}.`);
          expect(system).toContain("business's team in first-person plural");
          expect(system).toContain('Never use "we" in object position');
          expect(system).toContain("ONLY these three positions");
        }
      }
    }
  });

  it("gets a system prompt with no host, dish or food service lines", () => {
    const system = buildSystemPrompt("instant_post", "friendly_warm", undefined, brandFor(SOFTWARE));
    expect(system).toContain(`Business type: ${SOFTWARE}.`);
    expect(system).not.toMatch(/the host|the dish|food service|doors time|a song, a team/i);
  });

  describe("through writeCopy", () => {
    beforeEach(() => {
      vi.mocked(generatePlatformCopy).mockReset();
      vi.mocked(generatePlatformCopy).mockResolvedValue({
        facebook: { body: "Our planner guide is out.", cta_text: null, hashtags: [] },
        instagram: { body: "Our planner guide is out.", hashtags: [], link_in_bio_line: "See the habit table." },
      });
    });

    const brief = {
      contentType: "instant_post",
      title: "Planner guide",
      prompt: "Our guide is out.",
      platforms: ["facebook", "instagram"],
      tone: "friendly_warm",
      lengthPreference: "standard",
      includeHashtags: true,
      includeEmojis: true,
      ctaStyle: "default",
      placements: ["feed"],
      proofPoints: [],
      ctaLinks: { instagram: "https://example.com/guide" },
    } as unknown as ContentBrief;

    it("sends no pub wording and does not invent a booking line", async () => {
      const result = await writeCopy({ brief, brand: brandFor(PLANNERS), accountId: "account-1" });
      const [call] = vi.mocked(generatePlatformCopy).mock.calls;
      // The system prompt's one mention of pubs is the instruction not to write as one.
      const prompts = `${call[0].systemPrompt}\n${call[0].userPrompt}`.replace(
        "Do not write as a pub or hospitality venue unless the business type says it is one.",
        "",
      );
      expect(prompts).not.toMatch(PUB_WORDING);
      expect(result.processed.copy.instagram.link_in_bio_line).toBe("Details in bio.");
    });
  });

  describe("on an event campaign", () => {
    const brief = {
      contentType: "event",
      title: "Planning webinar",
      prompt: "An hour on weekly plans.",
      platforms: ["facebook", "instagram"],
      tone: "friendly_warm",
      lengthPreference: "standard",
      includeHashtags: true,
      includeEmojis: true,
      ctaStyle: "default",
      placements: ["feed"],
      proofPoints: [],
      ctaLinks: { facebook: "https://example.com/w", instagram: "https://example.com/w" },
      eventName: "Planning Webinar",
      eventDate: "2026-11-18",
      eventTime: "19:00",
    } as unknown as ContentBrief;

    it.each(SLOT_JOBS)("assumes no booking or night out (%s)", async (job) => {
      vi.mocked(generatePlatformCopy).mockReset();
      vi.mocked(generatePlatformCopy).mockResolvedValue({
        facebook: { body: "Our webinar is Wednesday.", cta_text: null, hashtags: [] },
        instagram: { body: "Our webinar is Wednesday.", hashtags: [], link_in_bio_line: "" },
      });
      const result = await writeCopy({
        brief,
        brand: brandFor(SOFTWARE),
        accountId: "account-1",
        scheduledAt: "2026-11-16T09:00:00Z",
        campaign: { job, position: 2, total: 3, earlierOpenings: [], earlierQuestions: [], allowQuestion: true },
      });
      const prompt = vi.mocked(generatePlatformCopy).mock.calls[0][0].userPrompt;
      expect(prompt).not.toMatch(/Book now|"Book Planning|the night|eating here|how to book/i);
      expect(result.processed.copy.instagram.link_in_bio_line).toBe(
        "Find out more about Planning Webinar through the link in our bio.",
      );
    });

    it("keeps a booking the model's line supplied", () => {
      const options = { generalBusiness: true };
      expect(nameEventInBookingLine("Link in bio to book.", "Planning Webinar", options)).toBe(
        "Book Planning Webinar through the link in our bio.",
      );
      expect(nameEventInBookingLine("Save a place through the link in our bio.", "Planning Webinar", options)).toBe(
        "For Planning Webinar, save a place through the link in our bio.",
      );
    });
  });

  it("never gets the food and drink pillar or pub keywords", () => {
    expect(inferContentPillar("", "", SOFTWARE)).toBe("behind_scenes");
    expect(inferContentPillar("Our new menu builder is live", "Quiz and bingo templates", SOFTWARE)).toBe("behind_scenes");
    expect(inferContentPillar("Come to our event", "", SOFTWARE)).toBe("events");
    expect(inferContentPillar("Christmas planners", "", PLANNERS)).toBe("seasonal");
    for (const pillar of ["behind_scenes", "events", "people"] as const) {
      expect(buildPillarNudge(pillar, [pillar, pillar], SOFTWARE)).not.toContain("Food & Drink");
    }
  });

  it("keeps food-time sentences and refuses the pub's menu link", () => {
    const body = "Our planner tracks food served from 12pm.";
    const params = { body, platform: "facebook", placement: "feed", businessType: PLANNERS } as const;
    expect(applyChannelRules(params).body).toBe(body);
    expect(lintContent(params).issues.map((issue) => issue.code)).not.toContain("claim_food_time");

    const lint = lintContent({
      body: "Menu: https://www.the-anchor.pub/sunday-roast Book: https://example.com/book",
      platform: "facebook",
      placement: "feed",
      businessType: SOFTWARE,
      context: {
        source: "tournament",
        screening_sport: "rugby_union",
        screening_menu_url: "https://www.the-anchor.pub/sunday-roast",
        ctaUrl: "https://example.com/book",
      },
    });
    expect(lint.issues.map((issue) => issue.code)).toContain("url_disallowed");
  });
});
