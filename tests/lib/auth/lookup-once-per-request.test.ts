import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * React's cache() only remembers while a page is being drawn. Vitest loads the
 * browser build, where it does nothing, so this uses the server build React
 * ships and stands in for Next: a store per page drawn, none in an action.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";
const BRAND_A = "22222222-2222-4222-8222-222222222222";
const BRAND_B = "33333333-3333-4333-8333-333333333333";

const state = vi.hoisted(() => ({
  cookie: "",
  userId: "",
  getUser: 0,
  queries: [] as string[],
  internals: null as null | { A: unknown },
}));

vi.mock("react", async () => {
  const { createRequire } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const load = createRequire(import.meta.url);
  // By file, as the package only offers it to a server build.
  const server = load(join(dirname(load.resolve("react")), "cjs/react.react-server.development.js"));
  state.internals = server.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  return { ...server, default: server };
});
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "x-cheers-brand": state.cookie })),
  cookies: vi.fn(async () => ({ get: () => ({ value: state.cookie }) })),
}));
vi.mock("next/dist/server/app-render/work-unit-async-storage.external", () => ({
  workUnitAsyncStorage: { getStore: () => ({ phase: "render" }) },
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: {
      getUser: async () => {
        state.getUser += 1;
        return { data: { user: { id: state.userId, email: `${state.userId}@example.com` } }, error: null };
      },
    },
  })),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceSupabaseClient: vi.fn(() => ({
    from: (table: string) => {
      state.queries.push(table);
      const rows: Record<string, unknown> = {
        app_admins: null,
        account_members: [BRAND_A, BRAND_B].map((account_id) => ({ account_id, role: "owner", created_at: "2026-01-01" })),
        accounts: [BRAND_A, BRAND_B].map((id) => ({ id, business_name: id, timezone: "Europe/London" })),
      };
      const result = { data: rows[table] ?? null, error: null };
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "eq", "in", "is", "order"]) chain[name] = () => chain;
      chain.maybeSingle = async () => result;
      chain.then = (resolve: (value: unknown) => unknown) => resolve(result);
      return chain;
    },
  })),
}));

/** One page being drawn: whatever is cached lives until it ends. */
async function drawPage<T>(page: () => Promise<T>): Promise<T> {
  const store = new Map<() => unknown, unknown>();
  state.internals!.A = {
    getCacheForType: (create: () => unknown) => {
      if (!store.has(create)) store.set(create, create());
      return store.get(create);
    },
  };
  try {
    return await page();
  } finally {
    state.internals!.A = null;
  }
}

const auth = () => import("@/lib/auth/server");

beforeEach(() => {
  state.cookie = BRAND_A;
  state.userId = USER_ID;
  state.getUser = 0;
  state.queries.length = 0;
});

describe("looking up who is signed in", () => {
  it("asks once while one page is drawn, however many parts ask", async () => {
    const { getCurrentUser, requireAuthContext } = await auth();

    await drawPage(() => Promise.all([getCurrentUser(), requireAuthContext(), requireAuthContext(), getCurrentUser()]));

    expect(state.getUser).toBe(1);
    expect(state.queries).toEqual(["app_admins", "account_members", "accounts"]);
  });

  it("never carries one page's answer to the next, or to another person", async () => {
    const { getCurrentUser } = await auth();

    const first = await drawPage(() => getCurrentUser());
    state.userId = "44444444-4444-4444-8444-444444444444";
    const second = await drawPage(() => getCurrentUser());

    expect(first?.id).toBe(USER_ID);
    expect(second?.id).toBe(state.userId);
    expect(state.getUser).toBe(2);
  });

  it("keeps nothing in an action or route", async () => {
    const { getCurrentUser } = await auth();

    await getCurrentUser();
    await getCurrentUser();

    expect(state.getUser).toBe(2);
  });

  it("shows the brand just picked when the page is redrawn after a switch", async () => {
    const { requireAuthContext } = await auth();

    expect((await requireAuthContext()).accountId).toBe(BRAND_A);
    state.cookie = BRAND_B;
    const redraw = await drawPage(() => requireAuthContext());

    expect(redraw.accountId).toBe(BRAND_B);
  });

  it("reads the brand on every call, even where the lookup is remembered", async () => {
    const { getCurrentUser } = await auth();

    const brands = await drawPage(async () => {
      const before = (await getCurrentUser())?.activeAccountId;
      state.cookie = BRAND_B;
      return [before, (await getCurrentUser())?.activeAccountId];
    });

    expect(brands).toEqual([BRAND_A, BRAND_B]);
  });
});
