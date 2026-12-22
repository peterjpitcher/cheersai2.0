import { describe, expect, it, vi } from "vitest";

import { PublishQueueWorker, createDefaultConfig } from "../supabase/functions/publish-queue/worker";

// LinkedIn and Pinterest content belongs to the app's own sender
// (SPEC-linkedin-pinterest-and-new-brands, piece 2). The legacy worker must
// leave it completely alone, and treat every other platform as it did before.

const NOW = "2026-12-22T12:00:00.000Z";
const WINDOW = "2026-12-22T12:05:00.000Z";

interface Call {
    table: string;
    method: string;
    args: unknown[];
}

function scheduledRow(platform: string): Record<string, string> {
    return { id: `content-${platform}`, account_id: "acc-1", platform, scheduled_for: NOW, placement: "feed" };
}

/** A Supabase stand-in that records every call and answers by table and operation. */
function buildClient(rows: Record<string, string>[]): { calls: Call[]; client: unknown } {
    const calls: Call[] = [];
    const client = {
        from(table: string) {
            let result: unknown = { data: null, error: null };
            const builder: Record<string, unknown> = {
                then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
            };
            for (const method of ["select", "in", "is", "lte", "limit", "returns", "order", "eq", "update", "insert"]) {
                builder[method] = vi.fn((...args: unknown[]) => {
                    calls.push({ table, method, args });
                    if (method === "select") {
                        if (table === "content_items") result = { data: rows, error: null };
                        if (table === "publish_jobs") result = { data: [], error: null };
                        if (table === "content_variants") {
                            result = {
                                data: [{ id: "variant-facebook", content_item_id: "content-facebook", updated_at: NOW }],
                                error: null,
                            };
                        }
                    }
                    return builder;
                });
            }
            return builder;
        },
    };
    return { calls, client };
}

async function ensureJobs(client: unknown): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const worker = new PublishQueueWorker(createDefaultConfig(), client as any);
    await PublishQueueWorker.prototype["ensureJobsForScheduledContent"].call(worker, WINDOW, NOW);
}

const writes = (calls: Call[]): Call[] => calls.filter((call) => call.method === "update" || call.method === "insert");

describe("publish worker and app-sent platforms", () => {
    it.each(["linkedin", "pinterest"])("leaves a %s post completely alone", async (platform) => {
        const { calls, client } = buildClient([scheduledRow(platform)]);

        await ensureJobs(client);

        expect(writes(calls)).toEqual([]);
        expect(new Set(calls.map((call) => call.table))).toEqual(new Set(["content_items"]));
    });

    it("still gives a facebook post its job and still fails an unknown platform in the same batch", async () => {
        const { calls, client } = buildClient(["facebook", "linkedin", "pinterest", "gbp"].map(scheduledRow));

        await ensureJobs(client);

        expect(calls.find((call) => call.table === "publish_jobs" && call.method === "in")?.args).toEqual([
            "content_item_id",
            ["content-facebook"],
        ]);
        expect(writes(calls)).toEqual([
            { table: "content_items", method: "update", args: [{ status: "failed", updated_at: NOW }] },
            {
                table: "notifications",
                method: "insert",
                args: [expect.objectContaining({
                    category: "publish_failed",
                    metadata: expect.objectContaining({ contentId: "content-gbp", platform: "gbp" }),
                })],
            },
            {
                table: "publish_jobs",
                method: "insert",
                args: [[{
                    content_item_id: "content-facebook",
                    variant_id: "variant-facebook",
                    status: "queued",
                    next_attempt_at: NOW,
                    placement: "feed",
                }]],
            },
        ]);
        expect(calls.filter((call) => call.table === "content_items" && call.method === "eq").map((call) => call.args))
            .toEqual([["id", "content-gbp"]]);
    });
});
