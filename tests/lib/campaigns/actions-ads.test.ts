import { redirect } from "next/navigation";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryConnectionsDb } from "../../helpers/in-memory-connections-db";

const requireAuthContextMock = vi.fn();
const revalidatePathMock = vi.hoisted(() => vi.fn());
const adTokenMocks = vi.hoisted(() => ({
  getMetaAdAccountTokens: vi.fn(),
  storeMetaAdAccountToken: vi.fn(),
}));

interface FromQueueEntry {
  table: string;
  builder: Record<string, unknown>;
}

let fromQueue: FromQueueEntry[] = [];

function seedBaseEnv() {
  const defaults: Record<string, string> = {
    ALERTS_SECRET: "test-alert",
    CRON_SECRET: "test-cron",
    FACEBOOK_APP_SECRET: "fb-secret",
    INSTAGRAM_APP_ID: "ig-app",
    INSTAGRAM_APP_SECRET: "ig-secret",
    INSTAGRAM_VERIFY_TOKEN: "verify",
    OPENAI_API_KEY: "openai",
    RESEND_API_KEY: "resend",
    RESEND_FROM: "notifications@test",
    SUPABASE_SERVICE_ROLE_KEY: "supabase",
    NEXT_PUBLIC_FACEBOOK_APP_ID: "fb-app",
    NEXT_PUBLIC_SITE_URL: "https://example.com",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
    NEXT_PUBLIC_SUPABASE_URL: "https://supabase.local",
  };

  Object.entries(defaults).forEach(([key, defaultValue]) => {
    if (!process.env[key]) {
      process.env[key] = defaultValue;
    }
  });
}

vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: requireAuthContextMock,
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      const next = fromQueue.shift();
      if (!next) {
        throw new Error(`Unexpected from("${table}") call: queue is empty`);
      }
      if (next.table !== table) {
        throw new Error(`Expected from("${next.table}") but received from("${table}")`);
      }
      return next.builder;
    },
  }),
}));

vi.mock("@/lib/meta/ad-account-tokens", () => adTokenMocks);

function useStoredTokens(accessToken: string | null, conversionsApiToken: string | null = null) {
  adTokenMocks.getMetaAdAccountTokens.mockReset();
  adTokenMocks.getMetaAdAccountTokens.mockResolvedValue({ accessToken, conversionsApiToken });
  adTokenMocks.storeMetaAdAccountToken.mockReset();
  adTokenMocks.storeMetaAdAccountToken.mockResolvedValue(undefined);
}

vi.mock("@/lib/meta/graph", () => ({
  getMetaGraphApiBase: () => "https://graph.facebook.com/v24.0",
  getMetaOAuthBase: () => "https://www.facebook.com/v24.0",
}));

vi.mock("next/cache", () => ({
  revalidatePath: revalidatePathMock,
}));

describe("startAdsOAuth", () => {
  // Supabase auth user ids are uuids, and oauth_states.created_by is a uuid column.
  const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ACCOUNT = "11111111-1111-4111-8111-111111111111";
  let db: InMemoryConnectionsDb;

  const ownerContext = (role: "owner" | "member" = "owner") => ({
    accountId: ACCOUNT,
    user: { id: USER },
    features: { paidAds: true, tournaments: true, managementImport: true, googlePosts: false },
    role,
  });

  // oauth_states is the in-memory table with production's constraints.
  const queueOAuthStates = () =>
    fromQueue.push({ table: "oauth_states", builder: db.client().from("oauth_states") as unknown as Record<string, unknown> });

  beforeAll(() => {
    seedBaseEnv();
  });

  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
    fromQueue = [];
    db = new InMemoryConnectionsDb();
    db.seed("accounts", [{ id: ACCOUNT }]);
    requireAuthContextMock.mockResolvedValue(ownerContext());
  });

  it("stores a login state that only the signed-in owner can finish", async () => {
    queueOAuthStates();
    const { startAdsOAuth } = await import("@/app/(app)/connections/actions-ads");

    const { url } = await startAdsOAuth();

    const [row] = db.rows("oauth_states");
    expect(row).toMatchObject({ provider: "facebook", account_id: ACCOUNT, created_by: USER, used_at: null, auth_code: null });
    // Expires with the column default (10 minutes), which the callback checks.
    expect(row.expires_at).not.toBeNull();
    expect(new URL(url).searchParams.get("state")).toBe(row.state);
    expect(db.rejected).toEqual([]);
    expect(fromQueue).toHaveLength(0);
  });

  it("sends a signed-out visitor to sign in without storing a state", async () => {
    requireAuthContextMock.mockImplementation(async () => redirect("/auth/login"));
    const { startAdsOAuth } = await import("@/app/(app)/connections/actions-ads");

    await expect(startAdsOAuth()).rejects.toThrow("NEXT_REDIRECT");
    expect(db.rows("oauth_states")).toHaveLength(0);
  });

  it("refuses a member before touching the database", async () => {
    requireAuthContextMock.mockResolvedValue(ownerContext("member"));
    const { startAdsOAuth } = await import("@/app/(app)/connections/actions-ads");

    await expect(startAdsOAuth()).rejects.toThrow("Only an owner of this brand can do that.");
    expect(db.rows("oauth_states")).toHaveLength(0);
  });

  it("fails loudly, storing nothing and returning no Meta link, when the state cannot be saved", async () => {
    queueOAuthStates();
    db.fail("oauth_states", "insert", 1);
    const { startAdsOAuth } = await import("@/app/(app)/connections/actions-ads");

    await expect(startAdsOAuth()).rejects.toMatchObject({ message: "connection refused" });
    expect(db.rows("oauth_states")).toHaveLength(0);
  });
});

describe("selectAdAccount", () => {
  beforeAll(() => {
    seedBaseEnv();
  });

  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
    revalidatePathMock.mockReset();
    fromQueue = [];
    useStoredTokens(null);
    requireAuthContextMock.mockResolvedValue({ accountId: "account-uuid-1", features: { paidAds: true, tournaments: true, managementImport: true, googlePosts: false }, role: "owner" });
  });

  it("should return error when no ads token exists", async () => {
    useStoredTokens(null);

    const { selectAdAccount } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await selectAdAccount("act_123456789");

    expect(result).toEqual({ error: "Meta Ads is not connected. Please connect it again." });
    expect(fromQueue).toHaveLength(0);
  });

  it("should return success when token exists and fetch succeeds", async () => {
    useStoredTokens("valid-token-abc");

    // Queue: meta_ad_accounts upsert
    const upsertBuilder: Record<string, unknown> = {};
    Object.assign(upsertBuilder, {
      upsert: vi.fn(async () => ({ error: null })),
    });

    fromQueue.push({ table: "meta_ad_accounts", builder: upsertBuilder });

    // Mock fetch for the Graph API account details call
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "act_123456789",
          currency: "GBP",
          timezone_name: "Europe/London",
        }),
        { status: 200 },
      ),
    );

    const { selectAdAccount } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await selectAdAccount("act_123456789");

    expect(result).toEqual({ success: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://graph.facebook.com/v24.0/act_123456789?fields=id%2Ccurrency%2Ctimezone_name&access_token=valid-token-abc",
      { signal: expect.any(AbortSignal) },
    );
    expect(upsertBuilder.upsert).toHaveBeenCalledWith(
      {
        account_id: "account-uuid-1",
        meta_account_id: "act_123456789",
        currency: "GBP",
        timezone: "Europe/London",
        setup_complete: true,
      },
      { onConflict: "account_id" },
    );
    expect(adTokenMocks.getMetaAdAccountTokens).toHaveBeenCalledWith(expect.anything(), "account-uuid-1");
    expect(revalidatePathMock).toHaveBeenCalledWith("/connections");
    expect(revalidatePathMock).toHaveBeenCalledWith("/campaigns");
    expect(fromQueue).toHaveLength(0);

    fetchSpy.mockRestore();
  });

  it("does not save an ad account Facebook will not open", async () => {
    useStoredTokens("valid-token-abc");
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "No access", code: 100 } }), { status: 400 }),
    );

    const { selectAdAccount } = await import("@/app/(app)/connections/actions-ads");
    const result = await selectAdAccount("act_123456789");

    expect(result).toEqual({
      error: "Facebook would not open that ad account, so it was not saved. Please try again, or reconnect Meta Ads.",
    });
    // Nothing was written: no table was asked for.
    expect(fromQueue).toHaveLength(0);
    fetchSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it("fails with plain words, logging the token store's error, instead of acting on a missing token", async () => {
    adTokenMocks.getMetaAdAccountTokens.mockReset();
    adTokenMocks.getMetaAdAccountTokens.mockRejectedValue(
      Object.assign(new Error("token could not be decrypted"), { name: "MetaAdTokenDecryptError" }),
    );
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { selectAdAccount } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await selectAdAccount("act_123456789");

    expect(result).toEqual({
      error: "We could not load your Meta Ads connection. Please try again, or reconnect Meta Ads.",
    });
    expect(fromQueue).toHaveLength(0);
    const logged = consoleErrorSpy.mock.calls.flat().map(String).join("\n");
    expect(logged).toContain("could not load the Meta Ads token before account selection");
    expect(logged).toContain("token could not be decrypted");
    consoleErrorSpy.mockRestore();
  });

  it("normalises numeric Meta account IDs before saving", async () => {
    useStoredTokens("valid-token-abc");

    const upsertBuilder: Record<string, unknown> = {};
    Object.assign(upsertBuilder, {
      upsert: vi.fn(async () => ({ error: null })),
    });

    fromQueue.push({ table: "meta_ad_accounts", builder: upsertBuilder });

    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "act_123456789",
          currency: "GBP",
          timezone_name: "Europe/London",
        }),
        { status: 200 },
      ),
    );

    const { selectAdAccount } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await selectAdAccount("123456789");

    expect(result).toEqual({ success: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://graph.facebook.com/v24.0/act_123456789?fields=id%2Ccurrency%2Ctimezone_name&access_token=valid-token-abc",
      { signal: expect.any(AbortSignal) },
    );
    expect(upsertBuilder.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ meta_account_id: "act_123456789" }),
      { onConflict: "account_id" },
    );
    expect(fromQueue).toHaveLength(0);

    fetchSpy.mockRestore();
  });

  it("should return error when db upsert fails", async () => {
    useStoredTokens("valid-token");

    const upsertBuilder: Record<string, unknown> = {};
    Object.assign(upsertBuilder, {
      upsert: vi.fn(async () => ({
        error: { message: "DB constraint violation" },
      })),
    });

    fromQueue.push({ table: "meta_ad_accounts", builder: upsertBuilder });

    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: "act_123", currency: "USD", timezone_name: "America/New_York" }),
        { status: 200 },
      ),
    );

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { selectAdAccount } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await selectAdAccount("act_123");

    expect(result).toEqual({ error: "We could not save that ad account. Please try again." });
    expect(consoleErrorSpy.mock.calls.flat().map(String).join("\n")).toContain("DB constraint violation");

    consoleErrorSpy.mockRestore();
    fetchSpy.mockRestore();
  });
});

describe("getAdAccountSetupStatus", () => {
  beforeAll(() => {
    seedBaseEnv();
  });

  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
    revalidatePathMock.mockReset();
    fromQueue = [];
    useStoredTokens(null);
    requireAuthContextMock.mockResolvedValue({ accountId: "account-uuid-1", features: { paidAds: true, tournaments: true, managementImport: true, googlePosts: false }, role: "owner" });
  });

  it("fails, and logs, rather than reporting disconnected when the status cannot be read", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const selectBuilder: Record<string, unknown> = {};
    const dbError = {
      message: "column meta_ad_accounts.conversions_api_access_token does not exist",
      code: "42703",
    };

    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: null,
        error: dbError,
      })),
    });

    fromQueue.push({ table: "meta_ad_accounts", builder: selectBuilder });

    const { getAdAccountSetupStatus } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    // "Not connected" would be untrue: the screen is told the read failed.
    await expect(getAdAccountSetupStatus()).rejects.toMatchObject({ code: "42703" });

    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("[ads] failed to load Meta Ads setup status"));
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("conversions_api_access_token"));
    expect(fromQueue).toHaveLength(0);

    consoleErrorSpy.mockRestore();
  });

  it("reports connected and CAPI configured from the encrypted token store", async () => {
    useStoredTokens("access-token", "capi-token");
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: {
          setup_complete: true,
          token_expires_at: null,
          meta_pixel_id: "123456789012345",
          conversion_event_name: "Purchase",
          conversion_optimisation_enabled: true,
        },
        error: null,
      })),
    });
    fromQueue.push({ table: "meta_ad_accounts", builder: selectBuilder });

    const { getAdAccountSetupStatus } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await getAdAccountSetupStatus();

    expect(selectBuilder.select).toHaveBeenCalledWith(expect.not.stringContaining("access_token"));
    expect(result.connected).toBe(true);
    expect(result.setupComplete).toBe(true);
    expect(result.conversionsApiConfigured).toBe(true);
  });

  it("shows disconnected when the stored token cannot be read", async () => {
    adTokenMocks.getMetaAdAccountTokens.mockReset();
    adTokenMocks.getMetaAdAccountTokens.mockRejectedValue(
      Object.assign(new Error("token could not be decrypted"), { name: "MetaAdTokenDecryptError" }),
    );
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: { setup_complete: true, token_expires_at: null, meta_pixel_id: null, conversion_event_name: null, conversion_optimisation_enabled: null },
        error: null,
      })),
    });
    fromQueue.push({ table: "meta_ad_accounts", builder: selectBuilder });

    const { getAdAccountSetupStatus } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await getAdAccountSetupStatus();

    expect(result.connected).toBe(false);
    expect(result.conversionsApiConfigured).toBe(false);
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("[ads] failed to load Meta Ads tokens for setup status"));
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("token could not be decrypted"));
    consoleErrorSpy.mockRestore();
  });

  it("fails rather than reporting disconnected when the token store cannot be reached", async () => {
    adTokenMocks.getMetaAdAccountTokens.mockReset();
    adTokenMocks.getMetaAdAccountTokens.mockRejectedValue(new Error("Failed to load Meta Ads tokens: timeout"));
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: { setup_complete: true, token_expires_at: null, meta_pixel_id: null, conversion_event_name: null, conversion_optimisation_enabled: null },
        error: null,
      })),
    });
    fromQueue.push({ table: "meta_ad_accounts", builder: selectBuilder });

    const { getAdAccountSetupStatus } = await import("@/app/(app)/connections/actions-ads");

    await expect(getAdAccountSetupStatus()).rejects.toThrow("Failed to load Meta Ads tokens");
    consoleErrorSpy.mockRestore();
  });
});

describe("updateAdAccountConversionSettings", () => {
  beforeAll(() => {
    seedBaseEnv();
  });

  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
    revalidatePathMock.mockReset();
    fromQueue = [];
    useStoredTokens(null);
    requireAuthContextMock.mockResolvedValue({ accountId: "account-uuid-1", features: { paidAds: true, tournaments: true, managementImport: true, googlePosts: false }, role: "owner" });
  });

  it("allows the legacy seed pixel ID when it is entered explicitly", async () => {
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: { setup_complete: true },
        error: null,
      })),
    });

    const updateEq = vi.fn(async () => ({ error: null }));
    const updateBuilder: Record<string, unknown> = {};
    Object.assign(updateBuilder, {
      update: vi.fn(() => ({ eq: updateEq })),
    });

    fromQueue.push(
      { table: "meta_ad_accounts", builder: selectBuilder },
      { table: "meta_ad_accounts", builder: updateBuilder },
    );

    const { updateAdAccountConversionSettings } = await import(
      "@/app/(app)/connections/actions-ads"
    );

    const result = await updateAdAccountConversionSettings({
      metaPixelId: "757659911002159",
    });

    expect(result).toEqual({ success: true });
    expect(updateBuilder.update).toHaveBeenCalledWith({
      meta_pixel_id: "757659911002159",
      conversion_event_name: "Purchase",
      conversion_optimisation_enabled: true,
    });
    expect(fromQueue).toHaveLength(0);
  });

  it("saves a real pixel as Purchase optimisation", async () => {
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: { setup_complete: true },
        error: null,
      })),
    });

    const updateEq = vi.fn(async () => ({ error: null }));
    const updateBuilder: Record<string, unknown> = {};
    Object.assign(updateBuilder, {
      update: vi.fn(() => ({ eq: updateEq })),
    });

    fromQueue.push(
      { table: "meta_ad_accounts", builder: selectBuilder },
      { table: "meta_ad_accounts", builder: updateBuilder },
    );

    const { updateAdAccountConversionSettings } = await import(
      "@/app/(app)/connections/actions-ads"
    );

    const result = await updateAdAccountConversionSettings({
      metaPixelId: "123456789012345",
    });

    expect(result).toEqual({ success: true });
    expect(updateBuilder.update).toHaveBeenCalledWith({
      meta_pixel_id: "123456789012345",
      conversion_event_name: "Purchase",
      conversion_optimisation_enabled: true,
    });
    expect(fromQueue).toHaveLength(0);
  });

  it("saves a Meta CAPI token when supplied", async () => {
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({
        data: { setup_complete: true },
        error: null,
      })),
    });

    const updateEq = vi.fn(async () => ({ error: null }));
    const updateBuilder: Record<string, unknown> = {};
    Object.assign(updateBuilder, {
      update: vi.fn(() => ({ eq: updateEq })),
    });

    const actionUpdateBuilder: Record<string, unknown> = {};
    const actionQuery: Record<string, unknown> = {};
    const contains = vi.fn(async () => ({ error: null }));
    const actionEq = vi.fn(() => actionQuery);
    Object.assign(actionQuery, { eq: actionEq, contains });
    Object.assign(actionUpdateBuilder, {
      update: vi.fn(() => actionQuery),
    });

    fromQueue.push(
      { table: "meta_ad_accounts", builder: selectBuilder },
      { table: "meta_ad_accounts", builder: updateBuilder },
      { table: "meta_optimisation_actions", builder: actionUpdateBuilder },
    );

    const { updateAdAccountConversionSettings } = await import(
      "@/app/(app)/connections/actions-ads"
    );

    const result = await updateAdAccountConversionSettings({
      metaPixelId: "123456789012345",
      conversionsApiAccessToken: "capi-token-1234567890",
    });

    expect(result).toEqual({ success: true });
    expect(updateBuilder.update).toHaveBeenCalledWith({
      meta_pixel_id: "123456789012345",
      conversion_event_name: "Purchase",
      conversion_optimisation_enabled: true,
    });
    expect(adTokenMocks.storeMetaAdAccountToken).toHaveBeenCalledWith(
      expect.anything(),
      "account-uuid-1",
      "conversions_api",
      "capi-token-1234567890",
    );
    expect(actionUpdateBuilder.update).toHaveBeenCalledWith({
      status: "skipped",
      error: "Superseded by updated Meta CAPI configuration.",
    });
    expect(actionEq).toHaveBeenNthCalledWith(1, "account_id", "account-uuid-1");
    expect(actionEq).toHaveBeenNthCalledWith(2, "status", "planned");
    expect(actionEq).toHaveBeenNthCalledWith(3, "action_type", "tracking_issue");
    expect(contains).toHaveBeenCalledWith("recommendation_payload", {
      category: "missing_capi_token",
    });
    expect(fromQueue).toHaveLength(0);
  });

  it("reports a failed CAPI token save and does not skip recommendations", async () => {
    const selectBuilder: Record<string, unknown> = {};
    Object.assign(selectBuilder, {
      select: vi.fn(() => selectBuilder),
      eq: vi.fn(() => selectBuilder),
      maybeSingle: vi.fn(async () => ({ data: { setup_complete: true }, error: null })),
    });
    const updateBuilder: Record<string, unknown> = {};
    Object.assign(updateBuilder, {
      update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
    });
    fromQueue.push(
      { table: "meta_ad_accounts", builder: selectBuilder },
      { table: "meta_ad_accounts", builder: updateBuilder },
    );
    adTokenMocks.storeMetaAdAccountToken.mockRejectedValue(new Error("Failed to store Meta Ads token: boom"));

    const { updateAdAccountConversionSettings } = await import(
      "@/app/(app)/connections/actions-ads"
    );
    const result = await updateAdAccountConversionSettings({
      metaPixelId: "123456789012345",
      conversionsApiAccessToken: "capi-token-1234567890",
    });

    expect(result).toEqual({ error: "We could not save the Conversions API token. Please try again." });
    expect(revalidatePathMock).not.toHaveBeenCalled();
    expect(fromQueue).toHaveLength(0);
  });
});
