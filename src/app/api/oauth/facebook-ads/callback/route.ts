import { unstable_rethrow } from "next/navigation";
import { NextRequest, NextResponse } from "next/server";

import { env } from "@/env";
import { getCurrentUser } from "@/lib/auth/server";
import { adAccountOpens, storedTokenOpens } from "@/lib/connections/ads-account-access";
import { ADS_CAMPAIGNS_STOPPED } from "@/lib/connections/ads-states";
import { claimOAuthState } from "@/lib/connections/oauth-state";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { deleteMetaAdAccountTokens, storeMetaAdAccountToken } from "@/lib/meta/ad-account-tokens";
import { getMetaGraphApiBase } from "@/lib/meta/graph";
import { redactMetaAccessTokens } from "@/lib/meta/redact";
import { countCampaignsThatCanSpend } from "@/lib/campaigns/live-spend";
import { fetchGrantedPermissions, fetchMetaUserId, metaGet } from "@/lib/connections/token-exchange";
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
    .select("id, account_id, used_at, created_by, redirect_to")
    .eq("state", state)
    .eq("provider", "facebook")
    .is("auth_code", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle<{
      id: string;
      account_id: string | null;
      used_at: string | null;
      created_by: string | null;
      redirect_to: string | null;
    }>();

  if (stateError || !oauthState) {
    logger.error("state lookup failed", toLoggableError(stateError));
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

    const short = await metaGet(`${graphBase}/oauth/access_token?${shortParams.toString()}`);

    if (!short.ok) {
      // Meta's text (token-redacted) goes to the log; the page gets a code it
      // turns into plain words (AdAccountSetup).
      logger.error("Meta Ads short-lived token exchange failed", new Error(resolveGraphError(short.json)), {
        accountId,
        status: short.status,
      });
      return adsError("token_exchange_failed");
    }

    const shortToken = typeof short.json?.access_token === "string" ? short.json.access_token : null;
    if (!shortToken) {
      return adsError("token_missing");
    }

    // Exchange for long-lived (60-day) token. A failure here fails the sign-in:
    // the short token would die within hours.
    const longParams = new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: env.client.NEXT_PUBLIC_FACEBOOK_APP_ID,
      client_secret: env.server.FACEBOOK_APP_SECRET,
      fb_exchange_token: shortToken,
    });

    const long = await metaGet(`${graphBase}/oauth/access_token?${longParams.toString()}`);
    const accessToken = long.ok && typeof long.json?.access_token === "string" ? long.json.access_token : null;
    if (!accessToken) {
      logger.error("Meta Ads long-lived token exchange failed", new Error(resolveGraphError(long.json)), { accountId });
      return adsError("token_exchange_failed");
    }
    const expiresIn = Number(long.json?.expires_in ?? 0);
    const tokenExpiresAt =
      Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;

    const granted = await fetchGrantedPermissions(accessToken);
    if (!["ads_management", "ads_read"].every((permission) => granted.includes(permission))) {
      return adsError("missing_permission");
    }

    // App-scoped Meta user id, so the data-deletion and deauthorise callbacks
    // can find this ads connection. Only written when known.
    const metaUserId = await fetchMetaUserId(accessToken);

    const { data: existing, error: existingError } = await supabase
      .from("meta_ad_accounts")
      .select("meta_account_id")
      .eq("account_id", accountId)
      .maybeSingle<{ meta_account_id: string | null }>();
    if (existingError) {
      logger.error("could not read the Meta Ads connection", toLoggableError(existingError), { accountId });
      return adsError("db_error");
    }

    // A reconnect keeps the chosen ad account when the new sign-in can still open it.
    let keepAccount = false;
    if (existing?.meta_account_id) {
      const opens = await adAccountOpens(existing.meta_account_id, accessToken);
      keepAccount = opens === "yes";
      if (opens === "unknown") return adsError("account_check_failed");
      // Without this account the app could not pause what is spending on it.
      if (!keepAccount && (await countCampaignsThatCanSpend(supabase, accountId)) > 0) {
        const before = await storedTokenOpens(supabase, accountId, existing.meta_account_id);
        if (before === "yes") return adsError("wrong_ad_account");
        if (before === "unknown") return adsError("account_check_failed");
        // Neither sign-in can reach it: only the owner can say it is safe.
        if (oauthState.redirect_to !== ADS_CAMPAIGNS_STOPPED) return adsError("confirm_stopped");
      }
    }

    // The token is never written to meta_ad_accounts: it goes encrypted into the
    // token store, which references that row, so a first connection makes it first.
    const connection = {
      token_expires_at: tokenExpiresAt,
      setup_complete: keepAccount,
      ...(metaUserId ? { meta_user_id: metaUserId } : {}),
    };

    if (!existing) {
      const { error: insertError } = await supabase
        .from("meta_ad_accounts")
        .upsert({ account_id: accountId, meta_account_id: "", ...connection }, { onConflict: "account_id" });
      if (insertError) {
        logger.error("upsert failed", toLoggableError(insertError));
        return adsError("db_error");
      }
    }

    // The saved token, as stored, to put back if the row cannot be updated.
    let previous: Record<string, unknown> | null = null;
    if (existing) {
      const { data, error } = await supabase
        .from("meta_ad_account_tokens")
        .select("account_id, token_type, ciphertext, iv, tag, key_version")
        .eq("account_id", accountId)
        .eq("token_type", "access")
        .maybeSingle<Record<string, unknown>>();
      if (error) {
        logger.error("could not read the saved Meta Ads token", toLoggableError(error), { accountId });
        return adsError("db_error");
      }
      previous = data;
    }

    try {
      await storeMetaAdAccountToken(supabase, accountId, "access", accessToken);
    } catch (storeError) {
      logger.error("token store failed", toLoggableError(storeError instanceof Error ? storeError.message : storeError));
      return adsError("db_error");
    }

    if (existing) {
      const { error: updateError } = await supabase
        .from("meta_ad_accounts")
        .update(connection)
        .eq("account_id", accountId);
      if (updateError) {
        logger.error("could not update the Meta Ads connection", toLoggableError(updateError), { accountId });
        await restoreAdsToken(supabase, accountId, previous);
        return adsError("db_error");
      }
    }

    return NextResponse.redirect(`${SITE_URL}/connections?ads_step=${keepAccount ? "reconnected" : "select_account"}`);
  } catch (error) {
    logger.error("unexpected error", toLoggableError(error));
    return adsError("unexpected_error");
  }
}

async function restoreAdsToken(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
  previous: Record<string, unknown> | null,
): Promise<void> {
  try {
    if (!previous) {
      await deleteMetaAdAccountTokens(supabase, [accountId], ["access"]);
      return;
    }
    const { error } = await supabase
      .from("meta_ad_account_tokens")
      .upsert(previous, { onConflict: "account_id,token_type" });
    if (error) throw new Error(error.message);
  } catch (error) {
    logger.error("could not put the previous Meta Ads token back", toLoggableError(error), { accountId });
  }
}

function adsError(code: string): NextResponse {
  return NextResponse.redirect(`${SITE_URL}/connections?ads_error=${code}`);
}

export const dynamic = "force-dynamic";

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
