"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  BRAND_HEADER,
  BRAND_SWITCHED_MESSAGE,
  HELD_COOKIE,
  STALE_BRAND,
  STALE_BRAND_COOKIE,
} from "@/lib/auth/action-signal";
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
}

export function brandGuardState(): { outOfDate: boolean; held: string | null } {
  return { outOfDate, held };
}

/** The value of a signal cookie, clearing it so it is read once. */
function takeCookie(name: string): string | null {
  const match = document.cookie.split("; ").find((part) => part.startsWith(`${name}=`));
  if (!match) return null;
  document.cookie = `${name}=; Max-Age=0; Path=/`;
  return decodeURIComponent(match.slice(name.length + 1));
}

function needsBrand(input: RequestInfo | URL, headers: Headers): boolean {
  if (headers.has("next-action")) return true;
  const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(address, window.location.origin);
  return url.origin === window.location.origin && url.pathname.startsWith("/api/create/");
}

type GuardedFetch = typeof fetch & { cheersBrandGuard?: true };

export function installBrandGuard(): void {
  if (typeof window === "undefined" || (window.fetch as GuardedFetch).cheersBrandGuard) return;
  const original = window.fetch;
  const guarded: GuardedFetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    if (!pageBrand || !needsBrand(input, headers)) return original.call(window, input, init);

    headers.set(BRAND_HEADER, outOfDate ? STALE_BRAND : pageBrand);
    const response = await original.call(window, input, { ...init, headers });
    if (takeCookie(STALE_BRAND_COOKIE) !== null) {
      // From here nothing this tab sends can be accepted, until it is reloaded.
      outOfDate = true;
      tell();
    }
    const state = takeCookie(HELD_COOKIE);
    if (state !== null) {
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

  useEffect(() => {
    const listener = () => setVersion((version) => version + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  if (outOfDate) {
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Reload needed"
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4"
      >
        <div className="w-full max-w-sm space-y-4 rounded-[var(--r-xl)] p-5" style={{ background: "var(--c-card)" }}>
          <p className="text-base" style={{ color: "var(--c-ink)" }}>
            {BRAND_SWITCHED_MESSAGE}
          </p>
          <Button type="button" variant="primary" className="min-h-11 w-full" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        </div>
      </div>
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
