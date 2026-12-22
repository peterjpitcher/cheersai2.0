import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { getPublishReadinessIssues } from "@/lib/publishing/preflight";

vi.mock("@/lib/tournament/content-freshness", () => ({ getTournamentContentIssue: vi.fn(async () => null) }));

/** A post whose saved wording is blank but which has a picture. */
function blankPost(): SupabaseClient {
  const rows: Record<string, unknown> = {
    content_variants: { media_ids: ["art-1"], body: "  \n " },
    content_items: { prompt_context: null, scheduled_for: null },
    accounts: { linkedin_enabled: true },
  };
  return {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        in: () => query,
        order: () => query,
        limit: () => query,
        returns: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

describe("LinkedIn preflight", () => {
  it("refuses a post with no words, even with an image", async () => {
    const issues = await getPublishReadinessIssues({
      supabase: blankPost(),
      accountId: "account-1",
      contentId: "content-1",
      platform: "linkedin",
      placement: "feed",
    });

    expect(issues.map((issue) => issue.code)).toContain("body_missing");
  });
});
