import { unstable_rethrow } from "next/navigation";
import { NextRequest, NextResponse } from "next/server";

import { completeOAuthConnect } from "@/app/(app)/connections/actions";
import { completeGoogleConnect } from "@/app/(app)/connections/google-actions";
import { completeLinkedInConnect } from "@/app/(app)/connections/linkedin-actions";
import { completePinterestConnect } from "@/app/(app)/connections/pinterest-actions";
import {
  GOOGLE_CONNECT_MESSAGES,
  GOOGLE_LOCATION_CHOICE_PATH,
  GOOGLE_PROVIDER,
} from "@/lib/connections/google-messages";
import {
  LINKEDIN_CONNECT_MESSAGES,
  LINKEDIN_ORGANISATION_CHOICE_PATH,
  LINKEDIN_PROVIDER,
} from "@/lib/connections/linkedin-messages";
import { CONNECT_MESSAGES } from "@/lib/connections/messages";
import {
  PINTEREST_BOARD_CHOICE_PATH,
  PINTEREST_CONNECT_MESSAGES,
  PINTEREST_PROVIDER,
} from "@/lib/connections/pinterest-messages";
import { PAGE_CHOICE_PATH } from "@/lib/connections/page-choice";
import { toastCodeFor } from "@/lib/connections/toast-messages";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { createServiceSupabaseClient } from "@/lib/supabase/service";
import { env } from "@/env";

// Google ("gbp") is accepted here, and completeGoogleConnect then refuses any
// brand without the googlePosts switch (decision D10). LinkedIn and Pinterest are
// the same with their own switches.
const SUPPORTED_PROVIDERS = new Set(["facebook", "instagram", GOOGLE_PROVIDER, LINKEDIN_PROVIDER, PINTEREST_PROVIDER]);

const logger = createLogger("oauth");

/**
 * OAuth callback route.
 * Receives the auth code and state from the provider, completes the token
 * exchange, stores tokens, and redirects to /connections with success/error
 * status, or to the Page chooser when the owner has to pick a Page. A Google
 * sign-in always goes on to the location picker: nothing is connected here.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  const { provider } = await params;
  if (!SUPPORTED_PROVIDERS.has(provider)) {
    return NextResponse.json({ error: "Unsupported provider" }, { status: 400 });
  }

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const errorParam = url.searchParams.get("error") ?? url.searchParams.get("error_message");
  const errorDescription = url.searchParams.get("error_description");

  const base = env.client.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");

  if (!state) {
    // Nothing to look up: send the owner back with plain words, not a JSON body.
    logger.warn("OAuth callback without a state", { provider, providerError: errorParam ?? null });
    return redirectToConnections(base, { oauth: "error", provider, message: CONNECT_MESSAGES.expiredLink });
  }

  if (errorParam || !code) {
    const reason = errorParam ?? errorDescription ?? "missing_code";
    await markOAuthStateFailed(state, provider, reason);
    logger.warn("OAuth callback without a code", { provider, reason });
    return redirectToConnections(base, {
      oauth: "error",
      provider,
      message: cancelledMessage(provider),
    });
  }

  if (provider === GOOGLE_PROVIDER) {
    try {
      const result = await completeGoogleConnect(code, state);
      if (!result.success || !result.locationChoice) {
        // completeGoogleConnect returns plain words and logs the detail itself.
        return redirectToConnections(base, {
          oauth: "error",
          provider,
          message: result.error ?? CONNECT_MESSAGES.finishFailed,
        });
      }
      // Only the random reference travels in the URL; the Google tokens stay
      // encrypted on the server until a location is chosen.
      const pickerUrl = new URL(GOOGLE_LOCATION_CHOICE_PATH, base);
      pickerUrl.searchParams.set("choice", result.locationChoice);
      return NextResponse.redirect(pickerUrl);
    } catch (error) {
      unstable_rethrow(error);
      logger.error("Google OAuth callback failed", toLoggableError(error), { provider });
      return redirectToConnections(base, {
        oauth: "error",
        provider,
        message: CONNECT_MESSAGES.finishFailed,
      });
    }
  }

  if (provider === LINKEDIN_PROVIDER) {
    try {
      const result = await completeLinkedInConnect(code, state);
      if (!result.success) {
        return redirectToConnections(base, {
          oauth: "error",
          provider,
          message: result.error ?? CONNECT_MESSAGES.finishFailed,
        });
      }
      if (result.organisationChoice) {
        // Several company pages: the owner chooses. Only the random reference travels.
        const chooserUrl = new URL(LINKEDIN_ORGANISATION_CHOICE_PATH, base);
        chooserUrl.searchParams.set("choice", result.organisationChoice);
        return NextResponse.redirect(chooserUrl);
      }
      return redirectToConnections(base, { oauth: "success", provider });
    } catch (error) {
      unstable_rethrow(error);
      logger.error("LinkedIn OAuth callback failed", toLoggableError(error), { provider });
      return redirectToConnections(base, { oauth: "error", provider, message: CONNECT_MESSAGES.finishFailed });
    }
  }

  if (provider === PINTEREST_PROVIDER) {
    try {
      const result = await completePinterestConnect(code, state);
      if (!result.success) {
        return redirectToConnections(base, {
          oauth: "error",
          provider,
          message: result.error ?? CONNECT_MESSAGES.finishFailed,
        });
      }
      if (result.boardChoice) {
        // Several boards: the owner chooses. Only the random reference travels.
        const chooserUrl = new URL(PINTEREST_BOARD_CHOICE_PATH, base);
        chooserUrl.searchParams.set("choice", result.boardChoice);
        return NextResponse.redirect(chooserUrl);
      }
      return redirectToConnections(base, { oauth: "success", provider });
    } catch (error) {
      unstable_rethrow(error);
      logger.error("Pinterest OAuth callback failed", toLoggableError(error), { provider });
      return redirectToConnections(base, { oauth: "error", provider, message: CONNECT_MESSAGES.finishFailed });
    }
  }

  try {
    const result = await completeOAuthConnect(provider, code, state);
    if (!result.success) {
      // completeOAuthConnect returns plain words and logs the detail itself.
      return redirectToConnections(base, {
        oauth: "error",
        provider,
        message: result.error ?? CONNECT_MESSAGES.finishFailed,
      });
    }
    if (result.pageChoice) {
      // Several Pages and no stored match: the owner chooses. Only the random
      // reference travels in the URL; the tokens stay encrypted on the server.
      const chooserUrl = new URL(PAGE_CHOICE_PATH, base);
      chooserUrl.searchParams.set("choice", result.pageChoice);
      return NextResponse.redirect(chooserUrl);
    }
    if (result.notice) {
      return redirectToConnections(base, { oauth: "success", provider, message: result.notice });
    }
  } catch (error) {
    // A signed-out owner is sent to sign in (requireOwnerContext redirects by
    // throwing), not to /connections with "NEXT_REDIRECT" as the message.
    unstable_rethrow(error);
    logger.error("OAuth callback failed", toLoggableError(error), { provider });
    return redirectToConnections(base, {
      oauth: "error",
      provider,
      message: CONNECT_MESSAGES.finishFailed,
    });
  }

  return redirectToConnections(base, { oauth: "success", provider });
}

export const dynamic = "force-dynamic";

function cancelledMessage(provider: string): string {
  if (provider === GOOGLE_PROVIDER) return GOOGLE_CONNECT_MESSAGES.cancelled;
  if (provider === LINKEDIN_PROVIDER) return LINKEDIN_CONNECT_MESSAGES.cancelled;
  if (provider === PINTEREST_PROVIDER) return PINTEREST_CONNECT_MESSAGES.cancelled;
  return CONNECT_MESSAGES.cancelled;
}

async function markOAuthStateFailed(state: string, provider: string, reason: string) {
  const supabase = createServiceSupabaseClient();
  // Login states only: a pending Page choice carries an encrypted auth_code, and
  // a crafted error callback naming its reference must not use it up.
  const { error } = await supabase
    .from("oauth_states")
    .update({
      used_at: new Date().toISOString(),
      error: reason,
    })
    .eq("state", state)
    .eq("provider", provider)
    .is("auth_code", null);

  if (error) {
    logger.error("failed to mark OAuth state as failed", toLoggableError(error), { provider });
  }
}

function redirectToConnections(base: string, params: Record<string, string>) {
  const redirectUrl = new URL("/connections", base);
  for (const [key, value] of Object.entries(params)) {
    // Words never travel in the address: only a code from the fixed list.
    redirectUrl.searchParams.set(key, key === "message" ? toastCodeFor(value) : value);
  }
  return NextResponse.redirect(redirectUrl);
}
