import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two tabs, one active-brand cookie: a page showing brand A sends brand A with
 * its action while the cookie now says brand B. Nothing may be written.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";
const BRAND_A = "22222222-2222-4222-8222-222222222222";
const BRAND_B = "33333333-3333-4333-8333-333333333333";

const request = vi.hoisted(() => ({
  brand: null as string | null,
  action: true,
  contentType: '',
  phase: "action" as string,
  cookie: "" as string,
  set: [] as Array<[string, string]>,
}));
const writes = vi.hoisted(() => [] as string[]);

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => {
    const value = new Headers();
    if (request.brand) value.set("x-cheers-brand", request.brand);
    if (request.action) value.set("next-action", "abc");
    if (request.contentType) value.set("content-type", request.contentType);
    return value;
  }),
  cookies: vi.fn(async () => ({
    get: () => ({ value: request.cookie }),
    set: (name: string, value: string) => request.set.push([name, value]),
  })),
}));
vi.mock("next/dist/server/app-render/work-unit-async-storage.external", () => ({
  workUnitAsyncStorage: { getStore: () => ({ phase: request.phase }) },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: { id: USER_ID, email: "o@example.com" } }, error: null }) },
  })),
}));

function builder(table: string) {
  const rows: Record<string, unknown> = {
    app_admins: null,
    account_members: [BRAND_A, BRAND_B].map((account_id) => ({ account_id, role: "owner", created_at: "2026-01-01" })),
    accounts: [BRAND_A, BRAND_B].map((id) => ({ id, business_name: id, timezone: "Europe/London" })),
  };
  const result = { data: rows[table] ?? null, error: null };
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "is", "order", "gt", "lt"]) chain[name] = () => chain;
  for (const name of ["insert", "update", "upsert", "delete"]) {
    chain[name] = () => {
      writes.push(`${table}.${name}`);
      return chain;
    };
  }
  chain.throwOnError = () => chain;
  chain.maybeSingle = async () => result;
  chain.single = async () => result;
  chain.then = (resolve: (value: unknown) => unknown) => resolve(result);
  return chain;
}
vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabaseClient: vi.fn(() => ({ from: builder, rpc: async () => ({ data: null, error: null }) })),
}));

const voice = {
  toneFormal: 0.5,
  tonePlayful: 0.5,
  keyPhrases: [],
  bannedTopics: [],
  bannedPhrases: [],
  defaultHashtags: [],
  defaultEmojis: [],
};

beforeEach(() => {
  writes.length = 0;
  request.set.length = 0;
  request.contentType = '';
  request.brand = BRAND_A;
  request.action = true;
  request.phase = "action";
  request.cookie = BRAND_B;
});

describe("a tab left open on another brand", () => {
  it("cannot save brand voice into the brand picked in another tab", async () => {
    const { updateBrandProfile } = await import("@/app/(app)/settings/actions");

    const result = await updateBrandProfile(voice);

    expect(result).toEqual({ success: false, error: expect.stringContaining("switched brand") });
    expect(writes).toEqual([]);
    expect(request.set).toEqual([["cheers_brand_stale", BRAND_A]]);
  });

  it("saves when the page and the active brand agree", async () => {
    request.cookie = BRAND_A;
    const { updateBrandProfile } = await import("@/app/(app)/settings/actions");

    await expect(updateBrandProfile(voice)).resolves.toMatchObject({ success: true });
    expect(writes).toEqual(["brand_profile.upsert"]);
  });

  it("cannot invite, remove or re-role anyone in the other brand", async () => {
    const team = await import("@/app/(app)/settings/team-actions");

    const results = [
      await team.inviteTeamMember({ email: "new@example.com", role: "member" }),
      await team.removeTeamMember(USER_ID),
      await team.setTeamMemberRole(USER_ID, "member"),
      await team.cancelTeamInvitation(USER_ID),
    ];

    for (const result of results) expect(result.error).toContain("switched brand");
    expect(writes).toEqual([]);
  });

  it("cannot start a checkout or open billing for it", async () => {
    const billing = await import("@/app/(app)/settings/billing-actions");

    const results = [
      await billing.startCheckout({ plan: "starter", interval: "month", accountId: BRAND_A }),
      await billing.openBillingPortal({ accountId: BRAND_A }),
      await billing.checkBillingAgain({ accountId: BRAND_A }),
    ];

    for (const result of results) expect(result.error).toContain("switched brand");
    expect(writes).toEqual([]);
  });

  it("refuses a tab that already knows it is out of date", async () => {
    request.brand = "stale";
    const { requireAuthContext } = await import("@/lib/auth/server");

    await expect(requireAuthContext()).rejects.toThrow("switched brand");
  });

  it("refuses a server action that does not say which brand it was for", async () => {
    request.brand = null;
    const { requireAuthContext } = await import("@/lib/auth/server");

    await expect(requireAuthContext()).rejects.toThrow("switched brand");
  });

  it("lets crons, callbacks and page loads through: no brand and no action", async () => {
    request.brand = null;
    request.action = false;
    const { requireAuthContext } = await import("@/lib/auth/server");

    await expect(requireAuthContext()).resolves.toMatchObject({ accountId: BRAND_B });
  });

  it("does not refuse the redraw that follows a brand switch", async () => {
    request.phase = "render";
    const { requireAuthContext } = await import("@/lib/auth/server");

    await expect(requireAuthContext()).resolves.toMatchObject({ accountId: BRAND_B });
    expect(request.set).toEqual([]);
  });
});

describe("a form post with no brand", () => {
  it.each(["multipart/form-data; boundary=x", "application/x-www-form-urlencoded"])("is refused as %s", async (contentType) => {
    const { assertPageBrand } = await import("@/lib/auth/brand-guard");
    Object.assign(request, { brand: null, action: false, phase: "action", contentType });

    await expect(assertPageBrand(BRAND_B)).rejects.toThrow("switched brand");
  });

  it("still passes a JSON request that names its own brand", async () => {
    const { assertPageBrand } = await import("@/lib/auth/brand-guard");
    Object.assign(request, { brand: null, action: false, phase: "action", contentType: "application/json" });

    await expect(assertPageBrand(BRAND_B)).resolves.toBeUndefined();
  });
});

describe("a picture upload that does not say which brand it is for", () => {
  it("uploads nothing and says the brand was switched", async () => {
    const { uploadTournamentBaseImage } = await import("@/app/actions/tournament-images");
    Object.assign(request, { brand: null, action: false, phase: "action", contentType: "multipart/form-data; boundary=x", cookie: BRAND_B });

    const result = await uploadTournamentBaseImage(new FormData());

    expect(result).toEqual({ success: false, error: expect.stringContaining("switched brand") });
    expect(writes).toEqual([]);
  });
});
