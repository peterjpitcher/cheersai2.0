import { describe, expect, it, vi } from "vitest";

import { getPlannerContentDetail } from "@/lib/planner/data";

const state = vi.hoisted(() => ({ assets: [] as unknown[], error: null as { message: string } | null, urls: {} as Record<string, string> }));

vi.mock("@/lib/supabase/service", () => ({
  tryCreateServiceSupabaseClient: () => ({
    storage: {
      from: () => ({
        createSignedUrls: async () => ({
          data: Object.entries(state.urls).map(([path, signedUrl]) => ({ path, signedUrl })),
          error: null,
        }),
      }),
    },
  }),
  createServiceSupabaseClient: () => ({}),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: async () => ({
    accountId: "acc-1",
    supabase: {
      from: (table: string) => {
        const data =
          table === "content_items"
            ? {
                id: "c-1", platform: "facebook", placement: "feed", status: "scheduled", scheduled_for: null,
                campaigns: null, publish_jobs: [], content_variants: { media_ids: ["shown", "unsigned", "gone"], body: "Words" },
              }
            : null;
        const list = table === "media_assets" ? { data: state.error ? null : state.assets, error: state.error } : { data: null, error: null };
        const query: Record<string, unknown> = {
          maybeSingle: async () => ({ data, error: null }),
          then: (done: (value: unknown) => unknown) => Promise.resolve(list).then(done),
        };
        for (const method of ["select", "eq", "is", "in", "returns"]) query[method] = () => query;
        return query;
      },
    },
  }),
}));

const asset = (id: string) => ({ id, file_name: `${id}.jpg`, media_type: "image", storage_path: `acc-1/${id}.jpg`, derived_variants: null });

describe("pictures on a post that cannot all be shown", () => {
  it("tells apart one with no preview from one that is gone", async () => {
    state.error = null;
    state.assets = [asset("shown"), asset("unsigned")];
    state.urls = { "acc-1/shown.jpg": "https://example.com/shown.jpg" };

    const detail = await getPlannerContentDetail("c-1");

    expect(detail?.media.map((media) => media.id)).toEqual(["shown"]);
    expect(detail?.unshownMedia).toEqual([{ id: "unsigned", mediaType: "image", fileName: "unsigned.jpg" }]);
    expect(detail?.lostMediaCount).toBe(1);
    expect(detail?.mediaUnread).toBe(false);
  });

  it("says when they could not be read at all", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.error = { message: "connection lost" };

    const detail = await getPlannerContentDetail("c-1");

    expect(detail?.mediaUnread).toBe(true);
    expect(detail?.lostMediaCount).toBe(0);
  });
});
