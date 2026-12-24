import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The session client against the real @supabase/ssr, with only the sign-in
 * service and the cookie store faked: which requests write cookies, and which
 * cannot.
 */

const PROJECT = "https://abcdefgh.supabase.co";
const COOKIE = "sb-abcdefgh-auth-token";
const USER = { id: "11111111-1111-4111-8111-111111111111", email: "owner@example.com", aud: "authenticated" };

vi.mock("@/env", () => ({
  env: { server: {}, client: { NEXT_PUBLIC_SUPABASE_URL: PROJECT, NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" } },
}));

const store = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  writes: [] as string[],
  readOnly: false,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => {
    const write = (name: string, value: string | null) => {
      // As Next does while a page is drawn.
      if (store.readOnly) throw new Error("Cookies can only be modified in a Server Action or Route Handler.");
      store.writes.push(name);
      if (value) store.cookies.set(name, value);
      else store.cookies.delete(name);
    };
    return {
      getAll: () => [...store.cookies].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => write(name, value),
      delete: (name: string) => write(name, null),
    };
  }),
}));

function session(accessToken: string, expiresInSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const value = {
    access_token: accessToken,
    refresh_token: `refresh-${accessToken}`,
    token_type: "bearer",
    expires_in: expiresInSeconds,
    expires_at: now + expiresInSeconds,
    user: USER,
  };
  return `base64-${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
}

function storedAccessToken(): string {
  const raw = store.cookies.get(COOKIE)!.replace(/^base64-/, "");
  return JSON.parse(Buffer.from(raw, "base64url").toString("utf8")).access_token as string;
}

const service = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.includes("/auth/v1/token?grant_type=refresh_token")) {
    const now = Math.floor(Date.now() / 1000);
    return json({
      access_token: "renewed",
      refresh_token: "refresh-renewed",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: now + 3600,
      user: USER,
    });
  }
  if (url.endsWith("/auth/v1/user")) {
    const sent = new Headers(init?.headers).get("authorization");
    return sent === "Bearer current" || sent === "Bearer renewed" ? json(USER) : json({ message: "expired" }, 401);
  }
  return json({ message: "not found" }, 404);
});

async function whoIsSignedIn(): Promise<string | undefined> {
  const { createServerSupabaseClient } = await import("@/lib/supabase/server");
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  return data.user?.id;
}

beforeEach(() => {
  vi.stubGlobal("fetch", service);
  service.mockClear();
  store.cookies.clear();
  store.writes.length = 0;
  store.readOnly = false;
});

describe("the session client's cookies", () => {
  it("writes nothing in an action when the session is still good", async () => {
    store.cookies.set(COOKIE, session("current", 3600));

    await expect(whoIsSignedIn()).resolves.toBe(USER.id);

    expect(store.writes).toEqual([]);
  });

  it("stores the renewed session in an action or route when the access token has expired", async () => {
    store.cookies.set(COOKIE, session("old", -60));

    await expect(whoIsSignedIn()).resolves.toBe(USER.id);

    expect(storedAccessToken()).toBe("renewed");
    expect(new Set(store.writes)).toEqual(new Set([COOKIE]));
  });

  it("still knows who is signed in while drawing a page, where nothing can be stored", async () => {
    store.cookies.set(COOKIE, session("old", -60));
    store.readOnly = true;

    await expect(whoIsSignedIn()).resolves.toBe(USER.id);

    expect(storedAccessToken()).toBe("old");
  });
});
