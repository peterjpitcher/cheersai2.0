import type { Mock } from "vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { decrypt } from "@/lib/token-vault";

const requireAuthContextMock = vi.fn();
const createServiceSupabaseClientMock = vi.fn();
const isSchemaMissingErrorMock = vi.fn();
const fromMock = vi.fn();

vi.mock("@/lib/auth/server", () => ({
  requireAuthContext: (...args: unknown[]) => requireAuthContextMock(...args),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabaseClient: (...args: unknown[]) => createServiceSupabaseClientMock(...args),
}));

vi.mock("@/lib/supabase/errors", () => ({
  isSchemaMissingError: (...args: unknown[]) => isSchemaMissingErrorMock(...args),
}));

function createQueryBuilder() {
  const builder: Record<string, unknown> = {};
  Object.assign(builder, {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    maybeSingle: vi.fn(),
    upsert: vi.fn(() => builder),
    single: vi.fn(),
    update: vi.fn(() => builder),
  });
  return builder as {
    select: Mock;
    eq: Mock;
    maybeSingle: Mock;
    upsert: Mock;
    single: Mock;
    update: Mock;
  };
}

describe("management app connection data", () => {
  beforeEach(() => {
    vi.resetModules();
    requireAuthContextMock.mockReset();
    createServiceSupabaseClientMock.mockReset();
    isSchemaMissingErrorMock.mockReset();
    fromMock.mockReset();
    vi.stubEnv("TOKEN_VAULT_KEY", "0".repeat(64));

    requireAuthContextMock.mockResolvedValue({
      features: { paidAds: true, tournaments: true, managementImport: true, googlePosts: false },
      accountId: "account-1",
      role: "owner",
    });
    createServiceSupabaseClientMock.mockReturnValue({
      from: fromMock,
    });
    isSchemaMissingErrorMock.mockImplementation((error: unknown) => {
      return typeof error === "object" && error !== null && (error as { code?: string }).code === "PGRST205";
    });
  });

  it("returns a default summary when the management connection table is missing", async () => {
    const builder = createQueryBuilder();
    builder.maybeSingle.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
      },
    });
    fromMock.mockReturnValue(builder);

    const { getManagementConnectionSummary, DEFAULT_MANAGEMENT_APP_BASE_URL } = await import(
      "@/lib/management-app/data"
    );
    const summary = await getManagementConnectionSummary();

    expect(summary).toMatchObject({
      baseUrl: DEFAULT_MANAGEMENT_APP_BASE_URL,
      enabled: true,
      configured: false,
      hasApiKey: false,
    });
  });

  it("throws migration guidance when reading config and schema is missing", async () => {
    const builder = createQueryBuilder();
    builder.maybeSingle.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
      },
    });
    fromMock.mockReturnValue(builder);

    const { getManagementConnectionConfig } = await import("@/lib/management-app/data");
    await expect(getManagementConnectionConfig()).rejects.toThrow("latest Supabase migrations");
  });

  it("throws migration guidance when saving and schema is missing", async () => {
    const builder = createQueryBuilder();
    builder.maybeSingle.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
      },
    });
    fromMock.mockReturnValue(builder);

    const { saveManagementConnection } = await import("@/lib/management-app/data");
    await expect(
      saveManagementConnection({
        baseUrl: "https://management.example.com",
        apiKey: "anch_test",
        enabled: true,
      }),
    ).rejects.toThrow("latest Supabase migrations");
  });

  it("throws migration guidance when updating connection test status and schema is missing", async () => {
    const builder = createQueryBuilder();
    builder.maybeSingle.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
      },
    });
    fromMock.mockReturnValue(builder);

    const { updateManagementConnectionTestResult } = await import("@/lib/management-app/data");
    await expect(
      updateManagementConnectionTestResult({
        status: "error",
        message: "failed",
      }),
    ).rejects.toThrow("latest Supabase migrations");
  });

  it("refuses to read or save the connection when the brand's import switch is off", async () => {
    requireAuthContextMock.mockResolvedValue({
      features: { paidAds: true, tournaments: true, managementImport: false, googlePosts: false },
      accountId: "account-1",
    });
    // Even with a stored, enabled connection row, nothing may be read.
    const builder = createQueryBuilder();
    builder.maybeSingle.mockResolvedValue({
      data: { base_url: "https://management.orangejelly.co.uk", api_key: "secret", enabled: true },
      error: null,
    });
    fromMock.mockReturnValue(builder);

    const { getManagementConnectionConfig, saveManagementConnection } = await import("@/lib/management-app/data");
    await expect(getManagementConnectionConfig()).rejects.toThrow("This brand doesn't have management app import switched on.");
    await expect(
      saveManagementConnection({ baseUrl: "https://management.orangejelly.co.uk", apiKey: "k", enabled: true }),
    ).rejects.toThrow("switched on");
    expect(fromMock).not.toHaveBeenCalled();
  });

  describe("where the key may go", () => {
    const stored = { base_url: "https://management.orangejelly.co.uk", api_key: "stored-key", enabled: true };

    function connection() {
      const builder = createQueryBuilder();
      builder.maybeSingle.mockResolvedValue({ data: stored, error: null });
      builder.single.mockResolvedValue({ data: stored, error: null });
      fromMock.mockReturnValue(builder);
      return builder;
    }

    it.each([
      "http://management.orangejelly.co.uk",
      "https://user@management.orangejelly.co.uk",
      "https://management.orangejelly.co.uk:8443",
      "https://other.test",
      "https://management.orangejelly.co.uk.other.test",
    ])("refuses %s", async (baseUrl) => {
      const builder = connection();
      const { saveManagementConnection } = await import("@/lib/management-app/data");
      await expect(saveManagementConnection({ baseUrl, apiKey: "k", enabled: true })).rejects.toThrow("not an allowed");
      expect(builder.upsert).not.toHaveBeenCalled();
    });

    it("keeps the stored key only while the origin is unchanged", async () => {
      const builder = connection();
      const { saveManagementConnection } = await import("@/lib/management-app/data");
      await expect(
        saveManagementConnection({ baseUrl: "https://management.example.com", enabled: true }),
      ).rejects.toThrow("type the API key again");
      expect(builder.upsert).not.toHaveBeenCalled();

      await saveManagementConnection({ baseUrl: "https://management.orangejelly.co.uk/", enabled: true });
      expect(builder.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ base_url: "https://management.orangejelly.co.uk", api_key: "" }),
        { onConflict: "account_id" },
      );
      expect(savedKey(builder)).toBe("stored-key");
    });

    const savedKey = (builder: ReturnType<typeof createQueryBuilder>) =>
      decrypt(JSON.parse((builder.upsert as unknown as Mock).mock.calls[0]![0].api_key_encrypted as string));

    const broken = { ...stored, api_key: "", api_key_encrypted: "not-a-payload" };

    function brokenConnection() {
      const builder = createQueryBuilder();
      builder.maybeSingle.mockResolvedValue({ data: broken, error: null });
      builder.single.mockResolvedValue({ data: stored, error: null });
      fromMock.mockReturnValue(builder);
      return builder;
    }

    it("says a stored key cannot be decrypted, and lets a new one replace it", async () => {
      const builder = brokenConnection();
      const { getManagementConnectionConfig, saveManagementConnection, ManagementConnectionInputError } = await import(
        "@/lib/management-app/data"
      );
      await expect(getManagementConnectionConfig()).rejects.toThrow("could not be decrypted");

      const kept = saveManagementConnection({ baseUrl: stored.base_url, enabled: true });
      await expect(kept).rejects.toThrow("could not be decrypted");
      await expect(saveManagementConnection({ baseUrl: stored.base_url, enabled: true })).rejects.toBeInstanceOf(
        ManagementConnectionInputError,
      );
      expect(builder.upsert).not.toHaveBeenCalled();

      await saveManagementConnection({ baseUrl: stored.base_url, apiKey: "new-key", enabled: true });
      expect(builder.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ api_key: "" }),
        { onConflict: "account_id" },
      );
      expect(savedKey(builder)).toBe("new-key");
    });

    it("keeps the key out of a failed write's error", async () => {
      const failure = { code: "23514", message: "violates check: typed-key", details: "Failing row contains (typed-key)" };
      const builder = createQueryBuilder();
      builder.maybeSingle.mockResolvedValueOnce({ data: stored, error: null }).mockResolvedValue({ data: null, error: failure });
      builder.single.mockResolvedValue({ data: null, error: failure });
      fromMock.mockReturnValue(builder);
      const { saveManagementConnection, updateManagementConnectionTestResult } = await import("@/lib/management-app/data");

      for (const write of [
        () => saveManagementConnection({ baseUrl: stored.base_url, apiKey: "typed-key", enabled: true }),
        () => updateManagementConnectionTestResult({ status: "ok", message: "" }),
      ]) {
        const thrown = await write().then(() => null, (error: unknown) => error);
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toContain("23514");
        expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain("typed-key");
      }
    });

    it("never returns the key, plain or encrypted, to the browser", async () => {
      const row = { ...stored, api_key_encrypted: "stored-payload" };
      const builder = createQueryBuilder();
      builder.maybeSingle.mockResolvedValue({ data: row, error: null });
      builder.single.mockResolvedValue({ data: row, error: null });
      fromMock.mockReturnValue(builder);
      const { getManagementConnectionSummary, saveManagementConnection, updateManagementConnectionTestResult } =
        await import("@/lib/management-app/data");

      const results = [
        await getManagementConnectionSummary(),
        await saveManagementConnection({ baseUrl: stored.base_url, apiKey: "typed-key", enabled: true }),
        await updateManagementConnectionTestResult({ status: "ok", message: "" }),
      ];
      for (const result of results) {
        expect(result.hasApiKey).toBe(true);
        expect(JSON.stringify(result)).not.toMatch(/stored-key|stored-payload|typed-key/);
      }
    });

    it("lets only an owner save or record a test", async () => {
      requireAuthContextMock.mockResolvedValue({
        features: { managementImport: true },
        accountId: "account-1",
        role: "member",
      });
      const builder = connection();
      const { saveManagementConnection, updateManagementConnectionTestResult } = await import("@/lib/management-app/data");
      await expect(
        saveManagementConnection({ baseUrl: stored.base_url, apiKey: "k", enabled: true }),
      ).rejects.toThrow("owner");
      await expect(updateManagementConnectionTestResult({ status: "ok", message: "" })).rejects.toThrow("owner");
      expect(builder.upsert).not.toHaveBeenCalled();
      expect(builder.update).not.toHaveBeenCalled();
    });
  });
});
