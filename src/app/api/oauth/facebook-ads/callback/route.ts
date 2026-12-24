import { unstable_rethrow } from "next/navigation";
import { NextRequest, NextResponse } from "next/server";

import { env } from "@/env";
import { getCurrentUser } from "@/lib/auth/server";
import { claimOAuthState } from "@/lib/connections/oauth-state";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { storeMetaAdAccountToken } from "@/lib/meta/ad-account-tokens";
import { getMetaGraphApiBase } from "@/lib/meta/graph";
import { redactMetaAccessTokens } from "@/lib/meta/redact";
import { fetchMetaUserId } from "@/lib/connections/token-exchange";
import { createServiceSupabaseClient } from "@/lib/supabase/service";

const SITE_URL = env.client.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
const REDIRECT_URI = `${SITE_URL}/api/oauth/facebook-ads/callback`;

const logger = createLogger("connections");

export async function GET(request: NextRequest): Promise<NextResponse> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const errorParam =
    url.searchParams.get("error") ?? url.searchParams.get("error_message");

  if (!state) {
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=missing_state`);
  }

  const supabase = createServiceSupabaseClient();

  // Validate the state token. Only an unexpired login state: a pending Page
  // choice (which carries an encrypted auth_code) is never a login check.
  const { data: oauthState, error: stateError } = await supabase
    .from("oauth_states")
    .select("id, account_id, used_at, created_by")
    .eq("state", state)
    .eq("provider", "facebook")
    .is("auth_code", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle<{ id: string; account_id: string | null; used_at: string | null; created_by: string | null }>();

  if (stateError || !oauthState) {
    console.error("[facebook-ads-callback] state lookup failed", stateError);
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=invalid_state`);
  }

  // Only the signed-in person who started this login (startAdsOAuth recorded
  // them in created_by) can finish it. Checked before anything is marked used:
  // no session, someone else, a row without created_by or a failed sign-in check
  // all get the invalid-state redirect. Ids only in the log, never the state.
  const refusal = { stateId: oauthState.id, accountId: oauthState.account_id, startedBy: oauthState.created_by };
  let userId: string | null;
  try {
    userId = (await getCurrentUser())?.id ?? null;
  } catch (error) {
    // Next's own control-flow signals pass through (as in the Facebook callback).
    unstable_rethrow(error);
    logger.error(
      "Meta Ads login refused: could not check who is signed in",
      error instanceof Error ? error : new Error(String(error)),
      refusal,
    );
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=invalid_state`);
  }
  if (!userId || oauthState.created_by !== userId) {
    logger.warn(
      userId ? "Meta Ads login refused: not started by the signed-in user" : "Meta Ads login refused: not signed in",
      { ...refusal, userId },
    );
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=invalid_state`);
  }

  if (oauthState.used_at) {
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=state_already_used`);
  }

  // Use the state, only if nobody else has since it was read above.
  const claim = await claimOAuthState(supabase, { id: oauthState.id, accountId: oauthState.account_id, userId });
  if (claim.status === "error") {
    logger.error("could not mark the Meta Ads state used", toLoggableError(claim.error), refusal);
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=invalid_state`);
  }
  if (claim.status === "used") {
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=state_already_used`);
  }

  if (errorParam || !code) {
    const reason = errorParam ?? "no_code";
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=${encodeURIComponent(reason)}`);
  }

  if (!oauthState.account_id) {
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=missing_account`);
  }

  const accountId = oauthState.account_id;

  // Paid ads are a per-brand switch. startAdsOAuth is already gated; this stops
  // a stale or replayed state completing for a brand without the feature.
  const { data: brand, error: brandError } = await supabase
    .from("accounts")
    .select("paid_ads_enabled")
    .eq("id", accountId)
    .maybeSingle<{ paid_ads_enabled: boolean | null }>();
  if (brandError || brand?.paid_ads_enabled !== true) {
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=not_available`);
  }

  try {
    const graphBase = getMetaGraphApiBase();

    // Exchange code for short-lived token
    const shortParams = new URLSearchParams({
      client_id: env.client.NEXT_PUBLIC_FACEBOOK_APP_ID,
      client_secret: env.server.FACEBOOK_APP_SECRET,
      redirect_uri: REDIRECT_URI,
      code,
    });

    const shortResponse = await fetch(
      `${graphBase}/oauth/access_token?${shortParams.toString()}`,
    );
    const shortJson = (await safeJson(shortResponse)) as Record<string, unknown> | null;

    if (!shortResponse.ok) {
      // Meta's text (token-redacted) goes to the log; the page gets a code it
      // turns into plain words (AdAccountSetup).
      logger.error("Meta Ads short-lived token exchange failed", new Error(resolveGraphError(shortJson)), {
        accountId,
        status: shortResponse.status,
      });
      return NextResponse.redirect(`${SITE_URL}/connections?ads_error=token_exchange_failed`);
    }

    const shortToken =
      typeof shortJson?.access_token === "string" ? shortJson.access_token : null;
    if (!shortToken) {
      return NextResponse.redirect(`${SITE_URL}/connections?ads_error=token_missing`);
    }

    // Exchange for long-lived (60-day) token
    const longParams = new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: env.client.NEXT_PUBLIC_FACEBOOK_APP_ID,
      client_secret: env.server.FACEBOOK_APP_SECRET,
      fb_exchange_token: shortToken,
    });

    const longResponse = await fetch(
      `${graphBase}/oauth/access_token?${longParams.toString()}`,
    );
    const longJson = (await safeJson(longResponse)) as Record<string, unknown> | null;

    let accessToken = shortToken;
    let tokenExpiresAt: string | null = null;

    if (longResponse.ok && typeof longJson?.access_token === "string") {
      accessToken = longJson.access_token;
      const expiresIn = Number(longJson?.expires_in ?? 0);
      if (Number.isFinite(expiresIn) && expiresIn > 0) {
        tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
      }
    } else {
      console.warn(
        "[facebook-ads-callback] long-lived token exchange failed, using short-lived token",
        resolveGraphError(longJson),
      );
      const shortExpiresIn = Number(shortJson?.expires_in ?? 0);
      if (Number.isFinite(shortExpiresIn) && shortExpiresIn > 0) {
        tokenExpiresAt = new Date(Date.now() + shortExpiresIn * 1000).toISOString();
      }
    }

    // App-scoped Meta user id, so the data-deletion and deauthorise callbacks
    // can find this ads connection. Only written when known.
    const metaUserId = await fetchMetaUserId(accessToken);

    // Upsert into meta_ad_accounts — setup_complete stays false until account is selected
    const { error: upsertError } = await supabase
      .from("meta_ad_accounts")
      .upsert(
        {
          account_id: accountId,
          token_expires_at: tokenExpiresAt,
          setup_complete: false,
          meta_account_id: "",
          ...(metaUserId ? { meta_user_id: metaUserId } : {}),
        },
        { onConflict: "account_id" },
      );

    if (upsertError) {
      console.error("[facebook-ads-callback] upsert failed", upsertError);
      return NextResponse.redirect(`${SITE_URL}/connections?ads_error=db_error`);
    }

    // The token is never written to meta_ad_accounts: it goes encrypted into the
    // token store, which references the row upserted above.
    try {
      await storeMetaAdAccountToken(supabase, accountId, "access", accessToken);
    } catch (storeError) {
      console.error(
        "[facebook-ads-callback] token store failed",
        storeError instanceof Error ? storeError.message : storeError,
      );
      return NextResponse.redirect(`${SITE_URL}/connections?ads_error=db_error`);
    }

    return NextResponse.redirect(`${SITE_URL}/connections?ads_step=select_account`);
  } catch (error) {
    console.error("[facebook-ads-callback] unexpected error", error);
    return NextResponse.redirect(`${SITE_URL}/connections?ads_error=unexpected_error`);
  }
}

export const dynamic = "force-dynamic";

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Meta's error as text, with any access token it echoes removed (it is logged, never put in the redirect). */
function resolveGraphError(payload: unknown): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const err = (payload as { error: { message?: string; type?: string; code?: number } })
      .error;
    const message = err?.message ?? "Unknown Graph API error";
    const type = err?.type ? `${err.type}: ` : "";
    const code = err?.code ? ` (code ${err.code})` : "";
    return redactMetaAccessTokens(`${type}${message}${code}`);
  }
  return "Facebook token exchange failed";
}
