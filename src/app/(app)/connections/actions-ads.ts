"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";

import { requireFeatureContext } from "@/lib/auth/features";
import { assertOwner } from "@/lib/auth/roles";
import { buildFacebookAdsOAuthUrl } from "@/lib/connections/oauth";
import {
  BOOKING_CONVERSION_EVENT_NAME,
  buildConversionReadiness,
} from "@/lib/campaigns/conversion-readiness";
import { countCampaignsThatCanSpend } from "@/lib/campaigns/live-spend";
import {
  deleteMetaAdAccountTokens,
  getMetaAdAccountTokens,
  storeMetaAdAccountToken,
} from "@/lib/meta/ad-account-tokens";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { storedTokenOpens } from "@/lib/connections/ads-account-access";
import { ADS_CAMPAIGNS_STOPPED } from "@/lib/connections/ads-states";
import { metaGet } from "@/lib/connections/token-exchange";
import { getMetaGraphApiBase } from "@/lib/meta/graph";
import { redactMetaAccessTokens } from "@/lib/meta/redact";
import { createServiceSupabaseClient } from "@/lib/supabase/service";

const TOKEN_EXPIRY_WARNING_DAYS = 7;

const logger = createLogger("ads");

/**
 * What the owner sees (tasks/SPEC-plain-error-messages.md). Meta's and the
 * database's own text goes to the log, never to the page.
 */
const ADS_MESSAGES = {
  tokenUnreadable: "We could not load your Meta Ads connection. Please try again, or reconnect Meta Ads.",
  notConnected: "Meta Ads is not connected. Please connect it again.",
  accountsFailed: "Facebook did not send your ad accounts. Please try again, or reconnect Meta Ads.",
  selectFailed: "We could not save that ad account. Please try again.",
  accountNotReadable: "Facebook would not open that ad account, so it was not saved. Please try again, or reconnect Meta Ads.",
  disconnectUnchecked: "Could not check your ad account, so Meta Ads is still connected. Please try again.",
  confirmStopped:
    "CheersAI can no longer reach your ad account, so it cannot pause your campaigns. Stop them in Ads Manager first, then confirm.",
  conversionSaveFailed: "We could not save the conversion settings. Please try again.",
  capiTokenSaveFailed: "We could not save the Conversions API token. Please try again.",
} as const;

interface AdAccountApiEntry {
  id: string;
  name: string;
  currency: string;
  timezone_name: string;
}

export interface AdAccountOption {
  id: string;
  name: string;
  currency: string;
  timezoneName: string;
}

export interface AdAccountSetupStatus {
  connected: boolean;
  setupComplete: boolean;
  tokenExpiringSoon: boolean;
  /** Set up once, but the sign-in is now missing, unreadable or out of date. */
  needsReconnect: boolean;
  metaPixelId: string | null;
  conversionEventName: string;
  conversionOptimisationEnabled: boolean;
  conversionReady: boolean;
  conversionIssues: string[];
  conversionsApiConfigured: boolean;
}

function normalizeMetaAccountId(value: string): string | null {
  const trimmed = value.trim();
  if (/^act_\d+$/.test(trimmed)) return trimmed;
  if (/^\d+$/.test(trimmed)) return `act_${trimmed}`;
  return null;
}

/**
 * Creates a state token in oauth_states and returns the Facebook Ads OAuth URL.
 * The state records the signed-in user (created_by): the callback refuses
 * anyone else. It expires after the column default of 10 minutes.
 */
export async function startAdsOAuth(options: { campaignsStopped?: boolean } = {}): Promise<{ url: string }> {
  const adsCtx = await requireFeatureContext('paidAds');
  assertOwner(adsCtx);
  const { accountId } = adsCtx;
  const supabase = createServiceSupabaseClient();

  const state = randomUUID();

  const { error } = await supabase.from("oauth_states").insert({
    provider: "facebook",
    state,
    account_id: accountId,
    created_by: adsCtx.user.id,
    ...(options?.campaignsStopped === true ? { redirect_to: ADS_CAMPAIGNS_STOPPED } : {}),
  });

  if (error) {
    // Still thrown (the page shows its own plain words for a failed start).
    logger.error("could not store the Meta Ads OAuth state", toLoggableError(error), { accountId });
    throw error;
  }

  const url = buildFacebookAdsOAuthUrl(state);
  return { url };
}

/**
 * Fetches the list of ad accounts available on the stored Meta access token.
 */
export async function fetchAdAccounts(): Promise<
  { success: true; accounts: AdAccountOption[] } | { success: false; error: string }
> {
  const adsCtx = await requireFeatureContext('paidAds');
  assertOwner(adsCtx);
  const { accountId } = adsCtx;
  const supabase = createServiceSupabaseClient();

  let accessToken: string | null;
  try {
    ({ accessToken } = await getMetaAdAccountTokens(supabase, accountId));
  } catch (error) {
    logger.error("could not load the Meta Ads token to list ad accounts", toLoggableError(error), { accountId });
    return { success: false, error: ADS_MESSAGES.tokenUnreadable };
  }

  if (!accessToken) {
    return { success: false, error: ADS_MESSAGES.notConnected };
  }

  try {
    const graphBase = getMetaGraphApiBase();
    const params = new URLSearchParams({
      fields: "id,name,currency,timezone_name",
      access_token: accessToken,
    });

    const response = await metaGet(`${graphBase}/me/adaccounts?${params.toString()}`);
    const json = response.json as { data?: AdAccountApiEntry[] } | null;

    if (!response.ok) {
      logger.error("Meta refused the ad account list", new Error(resolveGraphError(json)), { accountId, status: response.status });
      return { success: false, error: ADS_MESSAGES.accountsFailed };
    }

    const raw = Array.isArray(json?.data) ? json.data : [];
    const accounts: AdAccountOption[] = raw
      .map((entry) => {
        const id = normalizeMetaAccountId(entry.id);
        if (!id) return null;

        return {
          id,
          name: entry.name,
          currency: entry.currency,
          timezoneName: entry.timezone_name,
        } satisfies AdAccountOption;
      })
      .filter((entry): entry is AdAccountOption => Boolean(entry));

    return { success: true, accounts };
  } catch (error) {
    logger.error("could not list ad accounts", toLoggableError(error), { accountId });
    return { success: false, error: ADS_MESSAGES.accountsFailed };
  }
}

/**
 * Selects an ad account, fetches its details, and marks setup as complete.
 */
export async function selectAdAccount(
  metaAccountId: string,
): Promise<{ success?: boolean; error?: string }> {
  const normalizedMetaAccountId = normalizeMetaAccountId(metaAccountId);

  if (!normalizedMetaAccountId) {
    return { error: "Invalid ad account ID format." };
  }

  const adsCtx = await requireFeatureContext('paidAds');
  assertOwner(adsCtx);
  const { accountId } = adsCtx;
  const supabase = createServiceSupabaseClient();

  let accessToken: string | null;
  try {
    ({ accessToken } = await getMetaAdAccountTokens(supabase, accountId));
  } catch (error) {
    logger.error("could not load the Meta Ads token before account selection", toLoggableError(error), { accountId });
    return { error: ADS_MESSAGES.tokenUnreadable };
  }

  if (!accessToken) {
    return { error: ADS_MESSAGES.notConnected };
  }

  try {
    const graphBase = getMetaGraphApiBase();
    const params = new URLSearchParams({
      fields: "id,currency,timezone_name",
      access_token: accessToken,
    });

    const response = await metaGet(`${graphBase}/${normalizedMetaAccountId}?${params.toString()}`);
    const json = response.json as { id?: string; currency?: string; timezone_name?: string } | null;

    // An account this sign-in cannot open is never saved as set up.
    if (!response.ok || !json?.id) {
      logger.error("Meta did not confirm the chosen ad account", new Error(resolveGraphError(json)), {
        accountId,
        metaAccountId: normalizedMetaAccountId,
      });
      return { error: ADS_MESSAGES.accountNotReadable };
    }

    const currency = json.currency?.length ? json.currency : "GBP";
    const timezone = json.timezone_name?.length ? json.timezone_name : "Europe/London";

    const { error: upsertError } = await supabase
      .from("meta_ad_accounts")
      .upsert(
        {
          account_id: accountId,
          meta_account_id: normalizedMetaAccountId,
          currency,
          timezone,
          setup_complete: true,
        },
        { onConflict: "account_id" },
      );

    if (upsertError) {
      logger.error("could not save the selected Meta ad account", toLoggableError(upsertError), {
        accountId,
        metaAccountId: normalizedMetaAccountId,
      });
      return { error: ADS_MESSAGES.selectFailed };
    }

    revalidatePath("/connections");
    revalidatePath("/campaigns");

    return { success: true };
  } catch (error) {
    logger.error("could not select the Meta ad account", toLoggableError(error), {
      accountId,
      metaAccountId: normalizedMetaAccountId,
    });
    return { error: ADS_MESSAGES.selectFailed };
  }
}

/**
 * Returns the current setup status of the Meta Ads connection.
 */
export async function getAdAccountSetupStatus(): Promise<AdAccountSetupStatus> {
  const { accountId } = await requireFeatureContext('paidAds');
  const supabase = createServiceSupabaseClient();

  const { data, error } = await supabase
    .from("meta_ad_accounts")
    .select("setup_complete, token_expires_at, meta_pixel_id, conversion_event_name, conversion_optimisation_enabled")
    .eq("account_id", accountId)
    .maybeSingle<{
      setup_complete: boolean;
      token_expires_at: string | null;
      meta_pixel_id: string | null;
      conversion_event_name: string | null;
      conversion_optimisation_enabled: boolean | null;
    }>();

  if (error) {
    logger.error("failed to load Meta Ads setup status", toLoggableError(error), { accountId });
    // "Not connected" would be untrue. The screens show that the read failed.
    throw error;
  }

  if (!data) {
    return buildEmptyAdAccountStatus();
  }

  let tokens: { accessToken: string | null; conversionsApiToken: string | null };
  try {
    tokens = await getMetaAdAccountTokens(supabase, accountId);
  } catch (tokenError) {
    logger.error("failed to load Meta Ads tokens for setup status", toLoggableError(tokenError instanceof Error ? tokenError.message : tokenError), { accountId });
    // A token that cannot be decrypted is shown as disconnected, which prompts a reconnect.
    // A failed read is not a disconnection.
    if (!(tokenError instanceof Error && tokenError.name === "MetaAdTokenDecryptError")) throw tokenError;
    tokens = { accessToken: null, conversionsApiToken: null };
  }

  const connected = Boolean(tokens.accessToken);
  const setupComplete = Boolean(data.setup_complete);
  const conversionReadiness = buildConversionReadiness(data);

  let tokenExpiringSoon = false;
  if (data.token_expires_at) {
    const expiresAt = new Date(data.token_expires_at).getTime();
    const warnThreshold = Date.now() + TOKEN_EXPIRY_WARNING_DAYS * 24 * 60 * 60 * 1000;
    tokenExpiringSoon = expiresAt <= warnThreshold;
  }

  return {
    connected,
    setupComplete,
    tokenExpiringSoon,
    needsReconnect:
      setupComplete &&
      (!connected || Boolean(data.token_expires_at && new Date(data.token_expires_at).getTime() <= Date.now())),
    metaPixelId: conversionReadiness.pixelId,
    conversionEventName: conversionReadiness.eventName,
    conversionOptimisationEnabled: conversionReadiness.enabled,
    conversionReady: conversionReadiness.ready,
    conversionIssues: conversionReadiness.issues,
    conversionsApiConfigured: Boolean(tokens.conversionsApiToken),
  };
}

/**
 * Disconnects Meta Ads: deletes the stored ads and Conversions API tokens and
 * marks setup incomplete, so CheersAI holds no Meta ads credentials afterwards.
 * The ad account id, pixel id and conversion settings stay for a reconnect.
 *
 * Refused while a campaign can still spend (see countCampaignsThatCanSpend),
 * because without the token the app could no longer pause it. When the saved
 * sign-in can no longer open the ad account it cannot pause anything anyway, so
 * the owner may carry on by confirming the campaigns are stopped in Ads Manager.
 */
export async function disconnectAdAccount(
  options: { campaignsStopped?: boolean } = {},
): Promise<{ success?: boolean; error?: string; needsConfirmation?: boolean }> {
  const adsCtx = await requireFeatureContext('paidAds');
  assertOwner(adsCtx);
  const { accountId } = adsCtx;
  const supabase = createServiceSupabaseClient();

  let runningCampaigns: number;
  try {
    runningCampaigns = await countCampaignsThatCanSpend(supabase, accountId);
  } catch (campaignError) {
    logger.error("failed to check running campaigns before disconnect", toLoggableError(campaignError instanceof Error ? campaignError.message : campaignError), { accountId });
    return { error: "Could not check your campaigns, so Meta Ads is still connected. Please try again." };
  }

  if (runningCampaigns > 0) {
    const { data: adAccount, error: adAccountError } = await supabase
      .from("meta_ad_accounts")
      .select("meta_account_id")
      .eq("account_id", accountId)
      .maybeSingle<{ meta_account_id: string | null }>();
    if (adAccountError) {
      logger.error("could not read the ad account before disconnect", toLoggableError(adAccountError), { accountId });
      return { error: ADS_MESSAGES.disconnectUnchecked };
    }
    const opens = await storedTokenOpens(supabase, accountId, adAccount?.meta_account_id ?? "");
    if (opens === "unknown") return { error: ADS_MESSAGES.disconnectUnchecked };
    if (opens === "yes") {
      return {
        error: "Pause your running campaigns in Campaigns first, so spend cannot carry on after CheersAI loses access.",
      };
    }
    if (options?.campaignsStopped !== true) {
      return { needsConfirmation: true, error: ADS_MESSAGES.confirmStopped };
    }
    logger.warn("disconnecting Meta Ads on the owner's word that campaigns are stopped", { accountId });
  }

  try {
    await deleteMetaAdAccountTokens(supabase, [accountId], ["access", "conversions_api"]);
  } catch (tokenError) {
    logger.error("failed to delete Meta Ads tokens on disconnect", toLoggableError(tokenError instanceof Error ? tokenError.message : tokenError), { accountId });
    return { error: "Could not disconnect Meta Ads. Please try again." };
  }

  const { error: updateError } = await supabase
    .from("meta_ad_accounts")
    .update({ token_expires_at: null, setup_complete: false })
    .eq("account_id", accountId);

  if (updateError) {
    logger.error("failed to mark Meta Ads disconnected", toLoggableError(updateError), { accountId });
    return { error: "Could not disconnect Meta Ads. Please try again." };
  }

  revalidatePath("/connections");
  revalidatePath("/campaigns");

  return { success: true };
}

export async function updateAdAccountConversionSettings(input: {
  metaPixelId: string;
  conversionsApiAccessToken?: string;
}): Promise<{ success?: boolean; error?: string }> {
  const pixelId = input.metaPixelId.trim();
  const capiToken = input.conversionsApiAccessToken?.trim();

  if (!/^\d{5,30}$/.test(pixelId)) {
    return { error: "Enter the numeric Meta pixel ID for the venue." };
  }

  if (capiToken !== undefined && capiToken.length > 0 && capiToken.length < 20) {
    return { error: "Enter the full Meta Conversions API access token, or leave it blank to keep the existing token." };
  }

  const adsCtx = await requireFeatureContext('paidAds');
  assertOwner(adsCtx);
  const { accountId } = adsCtx;
  const supabase = createServiceSupabaseClient();

  const { data: current, error: fetchError } = await supabase
    .from("meta_ad_accounts")
    .select("setup_complete")
    .eq("account_id", accountId)
    .maybeSingle<{ setup_complete: boolean }>();

  if (fetchError) {
    logger.error("conversion settings: could not read the ad account", toLoggableError(fetchError), { accountId });
    return { error: ADS_MESSAGES.conversionSaveFailed };
  }

  if (!current?.setup_complete) {
    return { error: "Complete Meta Ads account setup before adding conversion tracking." };
  }

  const { error: updateError } = await supabase
    .from("meta_ad_accounts")
    .update({
      meta_pixel_id: pixelId,
      conversion_event_name: BOOKING_CONVERSION_EVENT_NAME,
      conversion_optimisation_enabled: true,
    })
    .eq("account_id", accountId);

  if (updateError) {
    logger.error("conversion settings: could not save", toLoggableError(updateError), { accountId });
    return { error: ADS_MESSAGES.conversionSaveFailed };
  }

  if (capiToken) {
    try {
      await storeMetaAdAccountToken(supabase, accountId, "conversions_api", capiToken);
    } catch (storeError) {
      logger.error("conversion settings: could not store the Conversions API token", toLoggableError(storeError), { accountId });
      return { error: ADS_MESSAGES.capiTokenSaveFailed };
    }

    await skipSupersededCapiRecommendations(supabase, accountId);
  }

  revalidatePath("/connections");
  revalidatePath("/campaigns");

  return { success: true };
}

async function skipSupersededCapiRecommendations(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
) {
  const { error } = await supabase
    .from("meta_optimisation_actions")
    .update({
      status: "skipped",
      error: "Superseded by updated Meta CAPI configuration.",
    })
    .eq("account_id", accountId)
    .eq("status", "planned")
    .eq("action_type", "tracking_issue")
    .contains("recommendation_payload", { category: "missing_capi_token" });

  if (error) {
    logger.error("failed to skip superseded CAPI recommendations", toLoggableError(error), { accountId });
  }
}

function buildEmptyAdAccountStatus(): AdAccountSetupStatus {
  return {
    connected: false,
    setupComplete: false,
    tokenExpiringSoon: false,
    needsReconnect: false,
    metaPixelId: null,
    conversionEventName: BOOKING_CONVERSION_EVENT_NAME,
    conversionOptimisationEnabled: false,
    conversionReady: false,
    conversionIssues: ["Connect Meta Ads before configuring booking optimisation."],
    conversionsApiConfigured: false,
  };
}

/** Meta's error as text, with any access token it echoes removed (it is logged, never shown). */
function resolveGraphError(payload: unknown): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const err = (
      payload as { error: { message?: string; type?: string; code?: number } }
    ).error;
    const message = err?.message ?? "Unknown Graph API error";
    const type = err?.type ? `${err.type}: ` : "";
    const code = err?.code ? ` (code ${err.code})` : "";
    return redactMetaAccessTokens(`${type}${message}${code}`);
  }
  return "Facebook Ads API request failed";
}
