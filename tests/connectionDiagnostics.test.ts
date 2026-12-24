import type { Mock } from "vitest";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthContextMock = vi.fn();
const isSchemaMissingErrorMock = vi.fn();
const returnsMock = vi.fn();

function seedBaseEnv(overrides: Record<string, string | undefined> = {}) {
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
    const override = overrides[key];
    if (typeof override === "string") {
      process.env[key] = override;
    } else if (!process.env[key]) {
      process.env[key] = defaultValue;
    }
  });

  if (overrides.ENABLE_CONNECTION_DIAGNOSTICS !== undefined) {
    process.env.ENABLE_CONNECTION_DIAGNOSTICS = overrides.ENABLE_CONNECTION_DIAGNOSTICS;
  }
}

const queryBuilder: Record<string, unknown> = {};
const vaultRows = vi.fn(async () => ({ data: [{ social_connection_id: "c1", token_type: "access" }], error: null }));

Object.assign(queryBuilder, {
  select: vi.fn(() => queryBuilder),
  eq: vi.fn(() => queryBuilder),
  order: vi.fn(() => queryBuilder),
  returns: (...args: unknown[]) => returnsMock(...args),
});

const fromMock = vi.fn((table?: string) =>
  table === "token_vault" ? { select: () => ({ in: () => vaultRows() }) } : queryBuilder,
);

vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: requireAuthContextMock,
}));

vi.mock("@/lib/supabase/errors", () => ({
  isSchemaMissingError: (...args: unknown[]) => isSchemaMissingErrorMock(...args),
}));

vi.mock("@/lib/supabase/service", () => ({
  tryCreateServiceSupabaseClient: () => ({
    from: fromMock,
  }),
}));

describe("listConnectionDiagnostics", () => {
  beforeAll(() => {
    seedBaseEnv();
  });

  beforeEach(() => {
    requireAuthContextMock.mockReset();
    requireAuthContextMock.mockResolvedValue({ accountId: "account-1" });
    isSchemaMissingErrorMock.mockReset();
    returnsMock.mockReset();
    (queryBuilder.select as Mock).mockClear();
    (queryBuilder.eq as Mock).mockClear();
    (queryBuilder.order as Mock).mockClear();
    fromMock.mockClear();
  });

  it("says only whether a token is held, and reads the live expiry column", async () => {
    const nowIso = new Date().toISOString();
    returnsMock.mockResolvedValue({
      data: [
        {
          id: "c1",
          provider: "facebook",
          status: "unknown",
          display_name: "Cheers Page",
          token_expires_at: nowIso,
          last_synced_at: null,
          updated_at: nowIso,
          metadata: { pageId: "123" },
        },
      ],
      error: null,
    });
    isSchemaMissingErrorMock.mockReturnValue(false);

    const { listConnectionDiagnostics } = await import("@/lib/connections/diagnostics");
    const result = await listConnectionDiagnostics();

    expect(result).toEqual([
      {
        provider: "facebook",
        status: "needs_action",
        displayName: "Cheers Page",
        accessTokenPreview: "Stored",
        refreshTokenPreview: null,
        expiresAt: nowIso,
        lastSyncedAt: null,
        updatedAt: nowIso,
        metadata: { pageId: "123" },
      },
    ]);
    expect(requireAuthContextMock).toHaveBeenCalled();
  });

  it("returns an empty array when schema missing", async () => {
    returnsMock.mockResolvedValue({ data: null, error: { message: "missing" } });
    isSchemaMissingErrorMock.mockReturnValue(true);

    const { listConnectionDiagnostics } = await import("@/lib/connections/diagnostics");
    const result = await listConnectionDiagnostics();

    expect(result).toEqual([]);
  });
});

describe("featureFlags.connectionDiagnostics", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("returns true when flag is truthy", async () => {
    seedBaseEnv({ ENABLE_CONNECTION_DIAGNOSTICS: "true" });
    const { featureFlags } = await import("@/env");
    expect(featureFlags.connectionDiagnostics).toBe(true);
  });

  it("returns false when flag is absent", async () => {
    seedBaseEnv({ ENABLE_CONNECTION_DIAGNOSTICS: "" });
    const { featureFlags } = await import("@/env");
    expect(featureFlags.connectionDiagnostics).toBe(false);
  });
});
