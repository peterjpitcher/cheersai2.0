import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthContextMock = vi.fn();

vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: (...args: unknown[]) => requireAuthContextMock(...args),
}));

function createBuilder(result: unknown) {
  const builder: Record<string, unknown> = {};
  Object.assign(builder, {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    returns: vi.fn(async () => result),
  });
  return builder;
}

describe("listConnectionSummaries", () => {
  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
  });

  it("does not show an active connection when publishing token is missing", async () => {
    const socialConnections = createBuilder({
      data: [
        {
          id: "conn-facebook",
          provider: "facebook",
          status: "active",
          display_name: "Cheers Page",
          platform_account_name: null,
          last_synced_at: null,
          token_expires_at: null,
          expires_at: null,
          access_token: null,
          metadata: { pageId: "123" },
        },
      ],
      error: null,
    });
    const tokenVault = createBuilder({ data: [], error: null });
    const from = vi.fn((table: string) => {
      if (table === "social_connections") return socialConnections;
      if (table === "token_vault") return tokenVault;
      if (table === "publish_jobs") return createBuilder({ data: [], error: null });
      throw new Error(`Unexpected table ${table}`);
    });
    requireAuthContextMock.mockResolvedValue({ accountId: "account-1", supabase: { from } });

    const { listConnectionSummaries } = await import("./data");
    const summaries = await listConnectionSummaries();
    const facebook = summaries.find((summary) => summary.provider === "facebook");

    expect(facebook).toMatchObject({
      status: "needs_action",
      ready: false,
      hasAccessToken: false,
    });
    expect(facebook?.issues.map((issue) => issue.code)).toContain("token_missing");
  });

  it("treats a token-vault access token as publish-ready", async () => {
    const socialConnections = createBuilder({
      data: [
        {
          id: "conn-facebook",
          provider: "facebook",
          status: "active",
          display_name: "Cheers Page",
          platform_account_name: null,
          last_synced_at: null,
          token_expires_at: null,
          expires_at: null,
          access_token: null,
          metadata: { pageId: "123" },
        },
      ],
      error: null,
    });
    const tokenVault = createBuilder({
      data: [{ social_connection_id: "conn-facebook" }],
      error: null,
    });
    const from = vi.fn((table: string) => {
      if (table === "social_connections") return socialConnections;
      if (table === "token_vault") return tokenVault;
      if (table === "publish_jobs") return createBuilder({ data: [], error: null });
      throw new Error(`Unexpected table ${table}`);
    });
    requireAuthContextMock.mockResolvedValue({ accountId: "account-1", supabase: { from } });

    const { listConnectionSummaries } = await import("./data");
    const summaries = await listConnectionSummaries();
    const facebook = summaries.find((summary) => summary.provider === "facebook");

    expect(facebook).toMatchObject({
      status: "active",
      ready: true,
      hasAccessToken: true,
    });
  });

  it("treats Instagram Page tokens with null expiry as active", async () => {
    const socialConnections = createBuilder({
      data: [
        {
          id: "conn-instagram",
          provider: "instagram",
          status: "expiring",
          display_name: "Cheers Instagram",
          platform_account_name: null,
          last_synced_at: null,
          token_expires_at: null,
          expires_at: null,
          access_token: null,
          metadata: { igBusinessId: "17841400000000000" },
        },
      ],
      error: null,
    });
    const tokenVault = createBuilder({
      data: [{ social_connection_id: "conn-instagram" }],
      error: null,
    });
    const from = vi.fn((table: string) => {
      if (table === "social_connections") return socialConnections;
      if (table === "token_vault") return tokenVault;
      if (table === "publish_jobs") return createBuilder({ data: [], error: null });
      throw new Error(`Unexpected table ${table}`);
    });
    requireAuthContextMock.mockResolvedValue({ accountId: "account-1", supabase: { from } });

    const { listConnectionSummaries } = await import("./data");
    const summaries = await listConnectionSummaries();
    const instagram = summaries.find((summary) => summary.provider === "instagram");

    expect(instagram).toMatchObject({
      status: "active",
      ready: true,
      hasAccessToken: true,
    });
    expect(instagram?.issues).toEqual([]);
  });

  it.each([
    ["the newest post that went out", { data: [{ updated_at: "2026-12-20T18:00:00.000Z" }], error: null }, { lastPublishedAt: "2026-12-20T18:00:00.000Z" }],
    ["a failed read", { data: null, error: { message: "connection lost" } }, { lastPublishedUnknown: true }],
  ])("reports %s, not when the account was connected", async (_case, jobs, expected) => {
    const socialConnections = createBuilder({
      data: [
        {
          id: "conn-facebook",
          provider: "facebook",
          status: "active",
          display_name: "Cheers Page",
          platform_account_name: null,
          last_synced_at: "2026-01-01T09:00:00.000Z",
          token_expires_at: null,
          expires_at: null,
          access_token: "token",
          metadata: { pageId: "123" },
        },
      ],
      error: null,
    });
    const publishJobs = createBuilder(jobs);
    const from = vi.fn((table: string) => {
      if (table === "social_connections") return socialConnections;
      if (table === "token_vault") return createBuilder({ data: [], error: null });
      return publishJobs;
    });
    requireAuthContextMock.mockResolvedValue({ accountId: "account-1", supabase: { from } });

    const { listConnectionSummaries } = await import("./data");
    const facebook = (await listConnectionSummaries()).find((summary) => summary.provider === "facebook");

    expect(facebook).toMatchObject(expected);
    expect(publishJobs.eq).toHaveBeenCalledWith("content_items.account_id", "account-1");
    expect(publishJobs.eq).toHaveBeenCalledWith("status", "succeeded");
  });
});
