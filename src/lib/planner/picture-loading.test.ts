import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetSignedLinks } from "@/lib/library/sign";
import { getPlannerContentDetail, getPlannerOverview } from "@/lib/planner/data";

import { filteringDb } from "../../../tests/helpers/filtering-db";

const state = vi.hoisted(() => ({ db: null as unknown, signings: [] as number[], fail: false }));

vi.mock("@/lib/supabase/service", () => ({
  tryCreateServiceSupabaseClient: () => ({
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[], seconds: number) => {
          state.signings.push(seconds);
          return state.fail
            ? { data: null, error: new Error("storage down") }
            : { data: paths.map((path) => ({ path, signedUrl: `https://files.test/${path}` })), error: null };
        },
      }),
    },
  }),
  createServiceSupabaseClient: () => ({}),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: async () => ({
    accountId: "acc-1",
    supabase: (state.db as ReturnType<typeof filteringDb>).client,
  }),
}));

beforeEach(() => {
  forgetSignedLinks();
  state.signings = [];
  state.fail = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.db = filteringDb({
    content_items: [
      {
        id: "c-1",
        account_id: "acc-1",
        platform: "facebook",
        placement: "feed",
        status: "scheduled",
        scheduled_for: "2026-12-10T10:00:00.000Z",
        deleted_at: null,
        campaigns: null,
        publish_jobs: [],
        content_variants: { media_ids: ["a"], body: "Words" },
      },
    ],
    media_assets: [
      {
        id: "a",
        account_id: "acc-1",
        file_name: "a.jpg",
        media_type: "image",
        storage_path: "acc-1/a/a.jpg",
        derived_variants: { thumb: "derived/a/thumb.jpg", square: "derived/a/square.jpg" },
      },
    ],
  });
});

const tiles = () =>
  getPlannerOverview({
    rangeStart: new Date("2026-12-09T00:00:00Z"),
    rangeEnd: new Date("2026-12-11T00:00:00Z"),
    includeActivity: false,
    includeTrash: false,
  });

describe("pictures in the planner", () => {
  it("shows the small picture on a tile", async () => {
    const overview = await tiles();

    expect(overview.items[0]?.mediaPreview?.url).toBe("https://files.test/derived/a/thumb.jpg");
  });

  it("shows the full picture on the post page, on a link that is reused", async () => {
    const first = await getPlannerContentDetail("c-1");
    const second = await getPlannerContentDetail("c-1");

    expect(first?.media[0]?.url).toBe("https://files.test/acc-1/a/a.jpg");
    expect(second?.media[0]?.url).toBe(first?.media[0]?.url);
    expect(state.signings).toEqual([24 * 60 * 60]);
  });

  it("says the post page could not load them when signing fails", async () => {
    state.fail = true;

    const detail = await getPlannerContentDetail("c-1");

    expect(detail?.mediaUnread).toBe(true);
  });
});
