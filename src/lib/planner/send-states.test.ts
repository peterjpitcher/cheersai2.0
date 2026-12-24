import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadSendHolds } from "@/lib/planner/send-states";
import type { ContentItem } from "@/types/content";

const mocks = vi.hoisted(() => ({
  jobs: { data: [] as unknown[], error: null as { message: string } | null },
  filters: [] as unknown[][],
  sendJobs: vi.fn(),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabaseClient: () => {
    const query: Record<string, unknown> = {
      then: (done: (value: unknown) => unknown) => Promise.resolve(mocks.jobs).then(done),
    };
    for (const method of ["from", "select", "eq", "in"]) {
      query[method] = (...args: unknown[]) => {
        mocks.filters.push([method, ...args]);
        return query;
      };
    }
    return query;
  },
}));
vi.mock("@/lib/platform-send/data", () => ({ listPlatformSendJobsForContent: mocks.sendJobs }));

const item = (id: string, status: string, platform = "facebook") => ({ id, status, platform }) as unknown as ContentItem;

beforeEach(() => {
  mocks.jobs = { data: [], error: null };
  mocks.filters.length = 0;
  mocks.sendJobs.mockReset().mockResolvedValue([]);
});

describe("which calendar posts are held or unconfirmed", () => {
  it("reads only the brand's jobs, for posts that are still waiting", async () => {
    mocks.jobs.data = [
      { content_item_id: "a", status: "held", error_code: null },
      { content_item_id: "b", status: "uncertain", error_code: "SEND_UNCONFIRMED" },
      { content_item_id: "c", status: "failed", error_code: "OTHER" },
    ];
    mocks.sendJobs.mockResolvedValue([{ contentItemId: "d", state: "held" }]);

    const holds = await loadSendHolds("acc-1", [
      item("a", "scheduled"),
      item("b", "publishing"),
      item("c", "scheduled"),
      item("d", "scheduled", "linkedin"),
      item("e", "posted"),
    ]);

    expect(Object.fromEntries(holds)).toEqual({ a: "held", b: "unconfirmed", d: "held" });
    expect(mocks.filters).toContainEqual(["eq", "account_id", "acc-1"]);
    expect(mocks.filters).toContainEqual(["in", "content_item_id", ["a", "b", "c"]]);
    expect(mocks.sendJobs).toHaveBeenCalledWith("acc-1", ["d"], expect.anything());
  });

  it("throws when the jobs cannot be read, rather than saying nothing is held", async () => {
    mocks.jobs.error = { message: "connection lost" };

    await expect(loadSendHolds("acc-1", [item("a", "scheduled")])).rejects.toThrow("connection lost");
  });

  it("reads nothing when nothing is waiting", async () => {
    await loadSendHolds("acc-1", [item("a", "posted"), item("b", "draft")]);

    expect(mocks.filters).toEqual([]);
  });
});

describe("a LinkedIn or Pinterest send nobody has confirmed", () => {
  // The send job says so while the post itself still reads as scheduled.
  it.each(["linkedin", "pinterest"])("is shown on a scheduled %s post", async (platform) => {
    mocks.sendJobs.mockResolvedValue([{ contentItemId: "a", state: "uncertain" }]);

    expect(Object.fromEntries(await loadSendHolds("acc-1", [item("a", "scheduled", platform)]))).toEqual({ a: "unconfirmed" });
  });
});
