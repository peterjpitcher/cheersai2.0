import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { getPublishReadinessIssues } from "@/lib/publishing/preflight";

vi.mock("@/lib/tournament/content-freshness", () => ({ getTournamentContentIssue: vi.fn(async () => null) }));

interface Pin {
  body?: string;
  preview?: Record<string, unknown>;
  mediaTypes?: string[];
  connected?: boolean;
}

function db({
  body = "Our autumn menu.",
  preview = { pinTitle: "Menu", pinLink: "https://example.test", pinBoardId: "111" },
  mediaTypes = ["image"],
  connected = true,
}: Pin = {}): SupabaseClient {
  const assets = mediaTypes.map((type, index) => ({ id: `m${index}`, media_type: type, processed_status: "ready" }));
  const rows: Record<string, unknown> = {
    content_variants: { media_ids: assets.map((asset) => asset.id), body, preview_data: preview },
    content_items: { prompt_context: null, scheduled_for: null },
    accounts: { pinterest_enabled: true },
    social_connections: connected ? { id: "c1", status: "active", metadata: {} } : null,
    token_vault: { social_connection_id: "c1", id: "t1" },
  };
  return {
    from: (table: string) => {
      const list = table === "media_assets" ? assets : table === "token_vault" && connected ? [rows.token_vault] : [];
      const query = {
        select: () => query,
        eq: () => query,
        in: () => query,
        order: () => query,
        limit: () => query,
        returns: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: list, count: list.length, error: null }).then(resolve),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

const codes = async (pin: Pin, placement: "feed" | "story" = "feed"): Promise<string[]> =>
  (
    await getPublishReadinessIssues({
      supabase: db(pin),
      accountId: "account-1",
      contentId: "content-1",
      platform: "pinterest",
      placement,
    })
  ).map((issue) => issue.code);

describe("Pinterest preflight", () => {
  it("passes a complete pin", async () => {
    expect(await codes({})).toEqual([]);
  });

  it.each([
    ["no words", { body: "  " }, "body_missing"],
    ["no image", { mediaTypes: [] }, "media_count"],
    ["two images", { mediaTypes: ["image", "image"] }, "media_count"],
    ["a video", { mediaTypes: ["video"] }, "media_type"],
    ["no link", { preview: { pinTitle: "Menu", pinBoardId: "111" } }, "pin_fields"],
    ["no board", { preview: { pinLink: "https://example.test" } }, "board_missing"],
    ["no connection", { connected: false }, "connection_missing"],
  ])("refuses a pin with %s", async (_label, pin, code) => {
    expect(await codes(pin)).toContain(code);
  });

  it("refuses a story", async () => {
    expect(await codes({}, "story")).toEqual(["story_unsupported"]);
  });
});
