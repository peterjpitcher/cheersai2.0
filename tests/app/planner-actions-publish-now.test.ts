import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CONTENT_ID = "0b6f5f4e-1c2d-4a3b-9e8f-7a6b5c4d3e2f";
const ACCOUNT_ID = "account-1";

const requireEntitledContextMock = vi.fn();
const readinessMock = vi.fn();
const enqueueMock = vi.fn();

vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: vi.fn(),
}));

vi.mock("@/lib/billing/entitlement-server", () => ({
  requireEntitledContext: requireEntitledContextMock,
}));

vi.mock("@/lib/publishing/preflight", () => ({
  getPublishReadinessIssues: readinessMock,
}));

vi.mock("@/lib/publishing/queue", () => ({
  enqueueAndDispatch: enqueueMock,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

type QueryResult = { data?: unknown; error?: unknown };

interface RecordedCall {
  table: string;
  op: "select" | "update" | "insert";
  payload?: Record<string, unknown>;
  filters: unknown[][];
}

/**
 * A Supabase stand-in that answers each table's queries in order and records
 * every write, so a test can assert what would reach the database.
 */
/** An update that asks for its rows gets one back unless the test queued otherwise. */
function written(result: QueryResult, updating: boolean): QueryResult {
  return updating && !result.error && result.data == null ? { ...result, data: [{ id: "row" }] } : result;
}

function createSupabaseMock(plan: Record<string, QueryResult[]>) {
  const cursors: Record<string, number> = {};
  const calls: RecordedCall[] = [];

  function nextFor(table: string): QueryResult {
    const queue = plan[table] ?? [];
    const index = cursors[table] ?? 0;
    cursors[table] = index + 1;
    return queue[index] ?? { data: null, error: null };
  }

  function createBuilder(table: string): Record<string, unknown> {
    const call: RecordedCall = { table, op: "select", filters: [] };
    calls.push(call);
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "neq", "gte", "lte", "order", "limit", "returns"]) {
      builder[method] = vi.fn((...args: unknown[]) => {
        call.filters.push([method, ...args]);
        return builder;
      });
    }
    builder.update = vi.fn((payload: Record<string, unknown>) => {
      call.op = "update";
      call.payload = payload;
      return builder;
    });
    builder.insert = vi.fn((payload: Record<string, unknown>) => {
      call.op = "insert";
      call.payload = payload;
      return builder;
    });
    builder.maybeSingle = vi.fn(() => Promise.resolve(nextFor(table)));
    builder.then = vi.fn((resolve, reject) => Promise.resolve(written(nextFor(table), call.op === "update" && table === "content_items")).then(resolve, reject));
    return builder;
  }

  return { client: { from: vi.fn((table: string) => createBuilder(table)) }, calls };
}

/** The queries a send-now makes, in order, for a post in `status`. */
function planFor(status: string, { timezone = "Europe/London", placement = "feed" } = {}) {
  const contentRow = {
    id: CONTENT_ID,
    status,
    placement,
    platform: "facebook",
    campaign_id: null,
    account_id: ACCOUNT_ID,
    prompt_context: null,
  };
  return {
    content_items: [
      { data: { id: CONTENT_ID, status }, error: null }, // publishPlannerContentNow's guard read
      { data: contentRow, error: null }, // updatePlannerContentSchedule's read
      ...(placement === "feed" ? [{ data: [], error: null }] : []), // same-day feed slots
      { data: null, error: null }, // the update
    ],
    accounts: [
      { data: { timezone }, error: null },
      { data: { timezone }, error: null },
    ],
    content_variants: [{ data: null, error: null }], // drift check: no copy to judge
    publish_jobs: [{ data: [{ id: "job-1", status: "queued" }], error: null }, { data: [{ id: "job-1" }], error: null }], // the job check, then the re-arm
  };
}

async function publishNow(plan: Record<string, QueryResult[]>) {
  const supabase = createSupabaseMock(plan);
  requireEntitledContextMock.mockResolvedValue({ supabase: supabase.client, accountId: ACCOUNT_ID });
  const { publishPlannerContentNow } = await import("@/app/(app)/planner/actions");
  const result = await publishPlannerContentNow({ contentId: CONTENT_ID });
  return { result, supabase };
}

function writes(calls: RecordedCall[]) {
  return calls.filter((call) => call.op !== "select");
}

describe("publishPlannerContentNow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    // Sunday 27 September 2026, 09:00:20 BST.
    vi.setSystemTime(new Date("2026-09-27T08:00:20.000Z"));
    readinessMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["scheduled", "failed"])("sends a %s post at the next whole minute through the schedule path", async (status) => {
    const { result, supabase } = await publishNow(planFor(status));

    expect(result).toMatchObject({ ok: true, scheduledFor: "2026-09-27T08:01:00.000Z", timezone: "Europe/London" });

    const contentUpdate = writes(supabase.calls).find((call) => call.table === "content_items");
    expect(contentUpdate?.payload).toMatchObject({ scheduled_for: "2026-09-27T08:01:00.000Z", status: "scheduled" });

    // The live worker only takes queued jobs whose next_attempt_at is due, so
    // the job must be re-queued with the new time and a clean slate.
    const jobUpdate = writes(supabase.calls).find((call) => call.table === "publish_jobs");
    expect(jobUpdate?.payload).toMatchObject({
      status: "queued",
      next_attempt_at: "2026-09-27T08:01:00.000Z",
      last_error: null,
      attempt: 0,
    });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("checks the 'publish' entitlement and scopes the post to the active brand", async () => {
    const { supabase } = await publishNow(planFor("scheduled"));

    expect(requireEntitledContextMock).toHaveBeenCalled();
    for (const [capability] of requireEntitledContextMock.mock.calls) {
      expect(capability).toBe("publish");
    }

    const guardRead = supabase.calls[0];
    expect(guardRead.table).toBe("content_items");
    expect(guardRead.filters).toContainEqual(["eq", "account_id", ACCOUNT_ID]);
    expect(guardRead.filters).toContainEqual(["is", "deleted_at", null]);
  });

  it("stops before any read when the brand is not entitled to publish", async () => {
    requireEntitledContextMock.mockRejectedValue(new Error("Your subscription does not allow publishing."));
    const { publishPlannerContentNow } = await import("@/app/(app)/planner/actions");

    await expect(publishPlannerContentNow({ contentId: CONTENT_ID })).rejects.toThrow("does not allow publishing");
    expect(readinessMock).not.toHaveBeenCalled();
  });

  it.each([
    ["draft", "Approve this draft before publishing it."],
    ["queued", "This post is already queued to go out."],
    ["publishing", "This post is being published now."],
    ["posted", "This post has already been published."],
    ["review", "Approve this post before publishing it."],
  ])("refuses a %s post, as the state machine does not allow it to move to queued", async (status, message) => {
    const { result, supabase } = await publishNow(planFor(status));

    expect(result).toEqual({ error: message });
    expect(writes(supabase.calls)).toHaveLength(0);
    expect(readinessMock).not.toHaveBeenCalled();
  });

  it("says so when the post is not in the active brand or is in Trash", async () => {
    const plan = { ...planFor("scheduled"), content_items: [{ data: null, error: null }] };

    const { result, supabase } = await publishNow(plan);

    expect(result).toEqual({ error: "That post could not be found. Refresh the planner and try again." });
    expect(writes(supabase.calls)).toHaveLength(0);
  });

  it("returns the preflight problems and writes nothing when the post is not ready", async () => {
    readinessMock.mockResolvedValue([{ code: "connection_missing", message: "Connect Facebook before scheduling this post." }]);

    const { result, supabase } = await publishNow(planFor("failed"));

    expect(result).toEqual({ error: "Connect Facebook before scheduling this post." });
    expect(writes(supabase.calls)).toHaveLength(0);
  });

  it("surfaces a database failure instead of reporting success", async () => {
    const plan: Record<string, QueryResult[]> = {
      ...planFor("scheduled"),
      publish_jobs: [{ data: [{ id: "job-1", status: "queued" }], error: null }, { data: null, error: { message: "connection reset" } }],
    };

    await expect(publishNow(plan)).rejects.toMatchObject({ message: "connection reset" });
  });

  // Stories, because a feed post's same-day slot search has its own clock-change
  // problem in updatePlannerContentSchedule, tracked separately. These pin how
  // the next-minute wall-clock time survives the round trip.
  // Feed posts go through the same-day slot search (fixed for clock changes in
  // #129); stories skip it. Both must send at the right instant.
  describe.each([
    ["story", { placement: "story" }],
    ["feed", { placement: "feed" }],
  ])("clock changes (Europe/London), %s post", (_label, story) => {

    it("sends in the repeated hour after the clocks go back (second pass, GMT)", async () => {
      // 01:30:20 GMT on 25 October 2026: the second time 01:30 happens.
      vi.setSystemTime(new Date("2026-10-25T01:30:20.000Z"));

      const { result } = await publishNow(planFor("scheduled", story));

      expect(result).toMatchObject({ ok: true, scheduledFor: "2026-10-25T01:31:00.000Z" });
    });

    it("sends in the first pass of that hour, while still on BST", async () => {
      // 01:30:20 BST on 25 October 2026 is 00:30:20 UTC.
      vi.setSystemTime(new Date("2026-10-25T00:30:20.000Z"));

      const { result } = await publishNow(planFor("scheduled", story));

      expect(result).toMatchObject({ ok: true, scheduledFor: "2026-10-25T00:31:00.000Z" });
    });

    it("refuses at 01:59 BST, whose next minute is 01:00 GMT, and writes nothing", async () => {
      vi.setSystemTime(new Date("2026-10-25T00:59:30.000Z"));
      const supabase = createSupabaseMock(planFor("scheduled", story));
      requireEntitledContextMock.mockResolvedValue({ supabase: supabase.client, accountId: ACCOUNT_ID });
      const { publishPlannerContentNow } = await import("@/app/(app)/planner/actions");

      // Returned, not thrown: production hides a thrown server action message.
      await expect(publishPlannerContentNow({ contentId: CONTENT_ID })).resolves.toEqual({
        error: "That time has already passed. Choose a future time.",
      });
      expect(writes(supabase.calls)).toHaveLength(0);
    });

    it("sends across the spring-forward gap at 02:00 BST", async () => {
      // 00:59:30 GMT on 29 March 2026; the next minute is 02:00 BST.
      vi.setSystemTime(new Date("2026-03-29T00:59:30.000Z"));

      const { result } = await publishNow(planFor("scheduled", story));

      expect(result).toMatchObject({ ok: true, scheduledFor: "2026-03-29T01:00:00.000Z" });
    });
  });

  it("works out the minute in the brand's own timezone", async () => {
    const { result } = await publishNow(planFor("scheduled", { timezone: "America/New_York" }));

    expect(result).toMatchObject({ ok: true, scheduledFor: "2026-09-27T08:01:00.000Z", timezone: "America/New_York" });
  });
});

describe("publishPlannerContentNow never sends a post twice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-27T08:00:20.000Z"));
    readinessMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["in_progress", "This post is being sent right now. Wait a minute, then check the planner."],
    ["succeeded", "This post has already been published."],
  ])("refuses a scheduled post whose job is %s, and writes nothing", async (jobStatus, message) => {
    const plan: Record<string, QueryResult[]> = planFor("scheduled");
    plan.publish_jobs = [{ data: [{ id: "job-1", status: jobStatus }], error: null }];
    const { result, supabase } = await publishNow(plan);

    expect(result).toEqual({ error: message });
    expect(writes(supabase.calls)).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("re-arms only queued, failed or held jobs", async () => {
    const { supabase } = await publishNow(planFor("failed"));

    const jobUpdate = writes(supabase.calls).find((call) => call.table === "publish_jobs");
    // One job, and only while it is still as it was read.
    expect(jobUpdate?.filters).toContainEqual(["eq", "id", "job-1"]);
    expect(jobUpdate?.filters).toContainEqual(["eq", "status", "queued"]);
  });

  it("creates no second job when the worker takes the job between the check and the update", async () => {
    const plan: Record<string, QueryResult[]> = planFor("scheduled");
    // The check sees a queued job; by the update the worker has taken it, so
    // the status-limited update matches nothing.
    plan.publish_jobs = [
      { data: [{ id: "job-1", status: "queued" }], error: null },
      { data: [], error: null },
    ];
    const { result } = await publishNow(plan);

    expect(result).toEqual({ error: "This post is being sent right now. Wait a minute, then check the planner." });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("still creates the job when the post has none", async () => {
    const plan: Record<string, QueryResult[]> = planFor("scheduled");
    plan.publish_jobs = [
      { data: [], error: null },
      { data: [], error: null },
    ];
    plan.content_variants = [{ data: null, error: null }, { data: { id: "variant-1" }, error: null }];
    const { result } = await publishNow(plan);

    expect(result).toMatchObject({ ok: true });
    expect(enqueueMock).toHaveBeenCalledOnce();
  });
});

describe("a send the owner chose to leave", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-27T08:00:20.000Z"));
    readinessMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const LEFT_JOB = { id: "job-1", status: "failed", error_code: "SEND_UNCONFIRMED_LEFT" };
  const leftPlan = () => ({ ...planFor("failed"), publish_jobs: [{ data: [LEFT_JOB], error: null }, { data: [{ id: "job-1" }], error: null }] });

  async function actions(plan: Record<string, QueryResult[]>) {
    const supabase = createSupabaseMock(plan);
    requireEntitledContextMock.mockResolvedValue({ supabase: supabase.client, accountId: ACCOUNT_ID });
    return { ...(await import("@/app/(app)/planner/actions")), supabase };
  }

  it("is not sent again by Publish now until the owner has said so", async () => {
    const { result, supabase } = await publishNow(leftPlan());

    expect(result).toMatchObject({ needsResendConfirm: true, error: expect.any(String) });
    expect(writes(supabase.calls)).toHaveLength(0);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("is not sent again by moving its time", async () => {
    const plan = leftPlan();
    plan.content_items = plan.content_items.slice(1);
    const { updatePlannerContentSchedule, supabase } = await actions(plan);

    const result = await updatePlannerContentSchedule({ contentId: CONTENT_ID, date: "2026-09-30", time: "18:00" });

    expect(result).toMatchObject({ needsResendConfirm: true });
    expect(writes(supabase.calls)).toHaveLength(0);
  });

  it("is queued again once the owner has confirmed", async () => {
    const { publishPlannerContentNow, supabase } = await actions(leftPlan());

    const result = await publishPlannerContentNow({ contentId: CONTENT_ID, confirmResend: true });

    expect(result).toMatchObject({ ok: true });
    expect(writes(supabase.calls).find((call) => call.table === "publish_jobs")?.payload).toMatchObject({ status: "queued" });
  });

  it("is not sent again by approving the post", async () => {
    const { approveDraftContent, supabase } = await actions({
      content_items: [{ data: { id: CONTENT_ID, status: "draft", placement: "feed", platform: "facebook", scheduled_for: "2026-09-30T17:00:00.000Z" }, error: null }],
      publish_jobs: [{ data: [LEFT_JOB], error: null }],
    });

    const result = await approveDraftContent({ contentId: CONTENT_ID });

    expect(result).toMatchObject({ needsResendConfirm: true });
    expect(writes(supabase.calls)).toHaveLength(0);
  });
});
