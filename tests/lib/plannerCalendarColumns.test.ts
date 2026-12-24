import { describe, expect, it, vi } from "vitest";

import { getContentForCalendar } from "@/lib/content/queries";

const selected = vi.hoisted(() => ({ columns: "", account: "" }));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: async () => {
    const query: Record<string, unknown> = {
      then: (done: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done),
    };
    for (const method of ["is", "or", "order", "gte", "lte"]) query[method] = () => query;
    query.select = (columns: string) => {
      selected.columns = columns;
      return query;
    };
    query.eq = (_column: string, value: string) => {
      selected.account = value;
      return query;
    };
    // The client itself must not be awaitable, or awaiting it would run the query.
    return { from: () => query };
  },
}));

describe("the calendar's read of posts", () => {
  it("names the columns it shows and leaves the heavy ones behind", async () => {
    await getContentForCalendar("acc-1", "2026-12-01", "2026-12-31");

    const columns = selected.columns.split(",").map((column) => column.trim());
    expect(columns).not.toContain("*");
    expect(columns).not.toContain("ai_generation_params");
    expect(columns).toEqual(
      expect.arrayContaining(["id", "status", "platform", "placement", "scheduled_for", "prompt_context", "campaigns(name)", "content_variants(body)"]),
    );
    expect(selected.account).toBe("acc-1");
  });
});
