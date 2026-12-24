// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const BRAND = "22222222-2222-4222-8222-222222222222";
const sent = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

async function load() {
  window.fetch = sent as unknown as typeof fetch;
  vi.resetModules();
  return import("@/components/providers/brand-guard");
}

function brandHeader(call: number): string | null {
  return new Headers(sent.mock.calls[call]?.[1]?.headers).get("x-cheers-brand");
}

const action = () => window.fetch("/settings", { method: "POST", headers: { "next-action": "abc" } });

afterEach(() => {
  cleanup();
  sent.mockReset();
  document.cookie = "cheers_brand_stale=; Max-Age=0; Path=/";
});

describe("the brand the screen sends", () => {
  it("goes with every action and create route, and with nothing else", async () => {
    sent.mockResolvedValue(new Response("ok"));
    const { BrandGuard } = await load();
    render(<BrandGuard accountId={BRAND} />);

    await action();
    await window.fetch("/api/create/event-artwork", { method: "POST" });
    await window.fetch("https://elsewhere.example/api/create/x");
    await window.fetch("/api/other");

    expect([0, 1, 2, 3].map(brandHeader)).toEqual([BRAND, BRAND, null, null]);
  });

  it("asks for a reload once refused, and can send nothing acceptable after that", async () => {
    sent.mockImplementation(async () => {
      document.cookie = `cheers_brand_stale=${BRAND}; Path=/`;
      return new Response("refused");
    });
    const { BrandGuard } = await load();
    render(<BrandGuard accountId={BRAND} />);

    await act(async () => {
      await action();
    });
    expect(screen.getByRole("alertdialog").textContent).toContain("You have switched brand");
    expect(document.cookie).not.toContain("cheers_brand_stale");

    await action();
    expect(brandHeader(1)).toBe("stale");
  });

  it("says the plan has lapsed when a held brand is refused, with the way to Billing", async () => {
    sent.mockImplementation(async () => {
      document.cookie = "cheers_brand_held=lapsed; Path=/";
      return new Response("refused");
    });
    const { BrandGuard } = await load();
    render(<BrandGuard accountId={BRAND} />);

    await act(async () => {
      await action();
    });

    expect(screen.getByRole("alert").textContent).toContain("subscription has lapsed");
    expect(screen.getByRole("link", { name: "Go to Billing" }).getAttribute("href")).toBe("/settings#billing");
  });
});

describe("what counts as this tab being out of date", () => {
  const OTHER = "33333333-3333-4333-8333-333333333333";

  async function refusedWith(value: string, during?: () => void) {
    sent.mockImplementation(async () => {
      during?.();
      document.cookie = `cheers_brand_stale=${value}; Path=/`;
      return new Response("refused");
    });
    const guard = await load();
    guard.resetBrandGuard();
    render(<guard.BrandGuard accountId={BRAND} />);
    await act(async () => {
      await action();
    });
    return guard;
  }

  it("leaves another brand's refusal for the tab that sent it", async () => {
    const guard = await refusedWith(OTHER);

    expect(guard.brandGuardState().outOfDate).toBe(false);
    expect(document.cookie).toContain(`cheers_brand_stale=${OTHER}`);
  });

  it("clears and ignores an empty one", async () => {
    const guard = await refusedWith("");

    expect(guard.brandGuardState().outOfDate).toBe(false);
    expect(document.cookie).not.toContain("cheers_brand_stale");
  });

  it("is not marked when the screen changed brand after the request went", async () => {
    let change = () => {};
    const guard = await refusedWith(BRAND, () => change());
    guard.resetBrandGuard();
    guard.setPageBrand(BRAND);
    change = () => guard.setPageBrand(OTHER);

    await act(async () => {
      await action();
    });

    expect(guard.brandGuardState().outOfDate).toBe(false);
  });

  it("sends the brand with a tournament picture upload", async () => {
    sent.mockResolvedValue(new Response("ok"));
    const { BrandGuard } = await load();
    render(<BrandGuard accountId={BRAND} />);

    await window.fetch("/api/tournaments/base-image", { method: "POST" });

    expect(brandHeader(0)).toBe(BRAND);
  });

  it.each([
    ["another brand is active", OTHER, true],
    ["the same brand is active", BRAND, false],
  ])("on coming back to the tab when %s", async (_name, active, shows) => {
    sent.mockImplementation(async () => Response.json({ accountId: active }));
    const { BrandGuard } = await load();
    render(<BrandGuard accountId={BRAND} />);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(sent).toHaveBeenCalledWith("/api/brand/active", expect.anything());
    expect(screen.queryByRole("alertdialog") !== null).toBe(shows);
  });

  it("remembers the page being moved to, until a button is pressed", async () => {
    sent.mockResolvedValue(new Response("ok"));
    await load();
    const { askedPath } = await import("@/lib/auth/asked-path");

    await window.fetch("/planner?week=2&_rsc=1abc", { headers: { rsc: "1" } });
    await window.fetch("/library", { headers: { rsc: "1", "next-router-prefetch": "1" } });
    await window.fetch("/login", { headers: { rsc: "1" } });
    expect(askedPath()).toBe("/planner?week=2");

    await action();
    expect(askedPath()).toBeNull();
  });
});
