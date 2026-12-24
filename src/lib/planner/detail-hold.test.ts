import { describe, expect, it, vi } from "vitest";

import { getPlannerContentDetail } from "@/lib/planner/data";

const row = vi.hoisted(() => ({ status: "scheduled", jobs: [] as unknown[], platform: "facebook" }));

vi.mock("@/lib/platform-send/data", () => ({
  listPlatformSendJobsForContent: async () => [{ contentItemId: "c-1", state: "uncertain", lastError: null }],
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: async () => ({
    accountId: "acc-1",
    supabase: {
      from: (table: string) => {
        const data =
          table === "content_items"
            ? {
                id: "c-1", platform: row.platform, placement: "feed", status: row.status, scheduled_for: null,
                campaigns: null, content_variants: null, publish_jobs: row.jobs,
              }
            : null;
        const query: Record<string, unknown> = { maybeSingle: async () => ({ data, error: null }) };
        for (const method of ["select", "eq", "is", "in"]) query[method] = () => query;
        return query;
      },
    },
  }),
}));

const unconfirmed = { status: "uncertain", error_code: "SEND_UNCONFIRMED", updated_at: "2026-12-01T00:00:00Z" };
const held = { status: "held", error_code: null, updated_at: "2026-12-01T00:00:00Z" };

describe("whether a post is shown as held or unconfirmed", () => {
  it.each([
    ["scheduled", [held], "held"],
    ["publishing", [unconfirmed], "unconfirmed"],
    ["posted", [unconfirmed], null],
    ["posted", [held], null],
    ["scheduled", [unconfirmed], null],
  ])("reads a %s post as %#", async (status, jobs, expected) => {
    row.status = status as string;
    row.jobs = jobs as unknown[];

    expect((await getPlannerContentDetail("c-1"))?.holdState).toBe(expected);
  });
});

describe("one post's send state", () => {
  it("says a scheduled LinkedIn post could not be confirmed", async () => {
    row.status = "scheduled";
    row.jobs = [];
    row.platform = "linkedin";

    expect((await getPlannerContentDetail("c-1"))?.holdState).toBe("unconfirmed");
    row.platform = "facebook";
  });

  it("says when a send was left unanswered", async () => {
    row.status = "failed";
    row.jobs = [{ status: "failed", error_code: "SEND_UNCONFIRMED_LEFT", updated_at: "2026-12-01T00:00:00Z" }];

    expect((await getPlannerContentDetail("c-1"))?.leftUnconfirmed).toBe(true);
  });
});
