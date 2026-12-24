"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  BRAND_HEADER,
  BRAND_SWITCHED_MESSAGE,
  HELD_COOKIE,
  STALE_BRAND,
  STALE_BRAND_COOKIE,
} from "@/lib/auth/action-signal";
import { forgetAskedPath, rememberAskedPath } from "@/lib/auth/asked-path";
import { ENTITLEMENT_MESSAGES } from "@/lib/billing/messages";
import { cn } from "@/lib/utils";

/**
 * Sends the brand on the screen with every action (and with the /api/create
 * routes the create screens call), and shows what the server says back: that
 * this tab is out of date, or that the brand is on hold. One place, so no form
 * or button needs to pass the brand itself.
 */

let pageBrand: string | null = null;
let outOfDate = false;
let held: string | null = null;
let actionsInFlight = 0;
const listeners = new Set<() => void>();

function tell(): void {
  listeners.forEach((listener) => listener());
}

export function setPageBrand(accountId: string | null): void {
  pageBrand = accountId;
}

/** Test helper: forget everything, as a full page load would. */
export function resetBrandGuard(): void {
  pageBrand = null;
  outOfDate = false;
  held = null;
  actionsInFlight = 0;
}

export function brandGuardState(): { outOfDate: boolean; held: string | null } {
  return { outOfDate, held };
}

function readCookie(name: string): string | null {
  const match = document.cookie.split("; ").find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

function clearCookie(name: string): void {
  document.cookie = `${name}=; Max-Age=0; Path=/`;
}

function addressOf(input: RequestInfo | URL): URL {
  const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(address, window.location.origin);
}

/** The routes a screen posts to directly, besides server actions. */
const BRAND_ROUTES = ["/api/create/", "/api/tournaments/base-image"];

function needsBrand(url: URL, headers: Headers): boolean {
  if (headers.has("next-action")) return true;
  return url.origin === window.location.origin && BRAND_ROUTES.some((route) => url.pathname.startsWith(route));
}

/** A page being moved to, as opposed to one fetched ahead of time. */
function isMove(headers: Headers): boolean {
  return headers.has("rsc") && !headers.has("next-router-prefetch") && !headers.has("next-router-segment-prefetch");
}

/**
 * Asks which brand is active now. Only a clear answer naming another brand, for
 * a screen that has not changed meanwhile and with no action under way (a brand
 * switch is one), marks the page out of date.
 */
async function checkShownBrand(): Promise<void> {
  const shown = pageBrand;
  if (!shown || outOfDate || actionsInFlight > 0) return;
  try {
    const response = await window.fetch("/api/brand/active", { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) return;
    const { accountId } = (await response.json()) as { accountId?: unknown };
    if (typeof accountId === "string" && accountId !== shown && pageBrand === shown && actionsInFlight === 0) {
      outOfDate = true;
      tell();
    }
  } catch {
    // Not knowing changes nothing: every action is still checked by the server.
  }
}

type GuardedFetch = typeof fetch & { cheersBrandGuard?: true };

export function installBrandGuard(): void {
  if (typeof window === "undefined" || (window.fetch as GuardedFetch).cheersBrandGuard) return;
  const original = window.fetch;
  const guarded: GuardedFetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const url = addressOf(input);
    const isAction = headers.has("next-action");
    if (isAction) forgetAskedPath();
    else if (isMove(headers) && url.origin === window.location.origin) rememberAskedPath(url);
    const shown = pageBrand;
    if (!shown || !needsBrand(url, headers)) return original.call(window, input, init);

    const sent = outOfDate ? STALE_BRAND : shown;
    headers.set(BRAND_HEADER, sent);
    if (isAction) actionsInFlight += 1;
    let response: Response;
    try {
      response = await original.call(window, input, { ...init, headers });
    } finally {
      if (isAction) actionsInFlight -= 1;
    }
    // The cookie is shared by every tab, so only the refusal of what this
    // request sent is this tab's news. An empty one belongs to nobody.
    const refused = readCookie(STALE_BRAND_COOKIE);
    if (refused === sent || refused === "") clearCookie(STALE_BRAND_COOKIE);
    if (refused === sent && pageBrand === shown) {
      // From here nothing this tab sends can be accepted, until it is reloaded.
      outOfDate = true;
      tell();
    }
    const state = readCookie(HELD_COOKIE);
    if (state !== null) {
      clearCookie(HELD_COOKIE);
      held = state;
      tell();
    }
    return response;
  };
  guarded.cheersBrandGuard = true;
  window.fetch = guarded;
}

// Installed as soon as this file loads in the browser, before any effect can run an action.
installBrandGuard();

export function BrandGuard({ accountId }: { accountId: string | null }) {
  const [, setVersion] = useState(0);

  // Layout effects run before every effect below this component, so the first
  // action a screen makes already carries its brand.
  useLayoutEffect(() => {
    installBrandGuard();
    setPageBrand(accountId);
  }, [accountId]);

  // Coming back to the tab, or moving to another page, can show another
  // brand's content under this one's name.
  const pathname = usePathname();
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    void checkShownBrand();
  }, [pathname]);

  useEffect(() => {
    const returned = () => {
      if (document.visibilityState !== "hidden") void checkShownBrand();
    };
    window.addEventListener("focus", returned);
    document.addEventListener("visibilitychange", returned);
    return () => {
      window.removeEventListener("focus", returned);
      document.removeEventListener("visibilitychange", returned);
    };
  }, []);

  useEffect(() => {
    const listener = () => setVersion((version) => version + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  if (outOfDate) {
    // Blocks the page until it is reloaded, so Escape and pressing away do nothing.
    return (
      <Dialog.Root open>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[140] bg-black/60" />
          <Dialog.Content
            role="alertdialog"
            aria-modal="true"
            aria-label="Reload needed"
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.preventDefault()}
            className="fixed left-1/2 top-1/2 z-[140] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-[var(--r-xl)] p-5"
            style={{ background: "var(--c-card)" }}
          >
            <Dialog.Title className="sr-only">Reload needed</Dialog.Title>
            <p className="text-base" style={{ color: "var(--c-ink)" }}>
              {BRAND_SWITCHED_MESSAGE}
            </p>
            <Button type="button" variant="primary" className="min-h-11 w-full" onClick={() => window.location.reload()}>
              Reload the page
            </Button>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  if (!held) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-3 bottom-24 z-[90] mx-auto max-w-md space-y-3 rounded-[var(--r-xl)] border p-4 shadow-lg"
      style={{ background: "var(--c-card)", borderColor: "var(--c-claret)", color: "var(--c-ink)" }}
    >
      <p className="text-sm">{ENTITLEMENT_MESSAGES[held as keyof typeof ENTITLEMENT_MESSAGES] ?? "This brand is on hold."}</p>
      <div className="flex flex-wrap gap-2">
        {held === "lapsed" || held === "incomplete" ? (
          <Link
            href="/settings#billing"
            className={cn(buttonVariants({ variant: "primary" }), "min-h-11")}
            onClick={() => {
              held = null;
              tell();
            }}
          >
            Go to Billing
          </Link>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          className="min-h-11"
          onClick={() => {
            held = null;
            tell();
          }}
        >
          Close
        </Button>
      </div>
    </div>
  );
}
