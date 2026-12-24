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
