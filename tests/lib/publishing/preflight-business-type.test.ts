import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getPublishReadinessIssues } from "@/lib/publishing/preflight";

vi.mock("@/lib/tournament/content-freshness", () => ({ getTournamentContentIssue: vi.fn(async () => null) }));

/** Answers each table with one row; anything not listed reads as empty. */
function fakeSupabase(businessType: string | null): SupabaseClient {
  const rows: Record<string, unknown> = {
    content_variants: { media_ids: [], body: "Our planner tracks food served from 12pm." },
    content_items: { prompt_context: null, scheduled_for: null },
    brand_profile: { business_type: businessType },
  };
  return {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

const codesFor = async (businessType: string | null, alreadyApproved?: boolean): Promise<string[]> => {
  const issues = await getPublishReadinessIssues({
    supabase: fakeSupabase(businessType),
    accountId: "account-1",
    contentId: "content-1",
    platform: "facebook",
    placement: "feed",
    alreadyApproved,
  });
  return issues.map((issue) => issue.code);
};

describe("preflight food-time check by business type", () => {
  it.each([null, "pub"])("still refuses unverified food times for a hospitality brand (%j)", async (type) => {
    expect(await codesFor(type)).toContain("lint_failed");
  });

  it("does not stop a post the owner already scheduled over a food time", async () => {
    expect(await codesFor("pub", true)).not.toContain("lint_failed");
  });

  it("does not apply it to a general business", async () => {
    expect(await codesFor("a stationery and planner guide website")).not.toContain("lint_failed");
  });
});
