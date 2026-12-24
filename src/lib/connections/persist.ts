/**
 * Saving and clearing Facebook and Instagram connections, shared by the OAuth
 * callback and the Page chooser. Plain server module, not a "use server" file,
 * so none of this is callable from the browser.
 *
 * Service-role client throughout: every social_connections query carries
 * .eq("account_id", accountId); token_vault has no account_id and is reached
 * only through the brand's own connection ids.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { CONNECTION_SAVE_MESSAGES } from "@/lib/connections/messages";
import { evaluateConnectionMetadata } from "@/lib/connections/metadata";
import { FACEBOOK_SCOPE_LIST, INSTAGRAM_SCOPE_LIST, type Provider } from "@/lib/connections/oauth";
import { deriveConnectionReadiness, hasTokenValue } from "@/lib/connections/readiness";
import { readPageTokenExpiry, type ProviderTokenExchange } from "@/lib/connections/token-exchange";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { storeEncryptedToken } from "@/lib/providers/token-helpers";
import { isSchemaMissingError } from "@/lib/supabase/errors";

const logger = createLogger("connections");

export interface BrandConnection {
  id: string;
  provider: Provider;
  metadata: Record<string, unknown>;
  /** A token is held (token_vault, or the legacy plaintext column). */
  hasAccessToken: boolean;
}

export type BrandConnections = Partial<Record<Provider, BrandConnection>>;

type SaveResult = { success: boolean; error?: string };

/** The OAuth scopes requested for each platform; stored so the record matches the request. */
export function scopesForProvider(provider: Provider): string[] {
  return provider === "facebook" ? [...FACEBOOK_SCOPE_LIST] : [...INSTAGRAM_SCOPE_LIST];
}

export function metadataString(connection: BrandConnection | undefined, key: string): string | null {
  const value = connection?.metadata[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * The Page the OTHER platform is connected to, only while it holds a token.
 * A disconnected row keeps its metadata for a reconnect but no longer binds.
 */
export function linkedPageIdFor(provider: Provider, connections: BrandConnections): string | null {
  const other = connections[provider === "facebook" ? "instagram" : "facebook"];
  return other?.hasAccessToken ? metadataString(other, "pageId") : null;
}

/** The brand's Facebook and Instagram rows and whether each holds a token. Throws on a query error. */
export async function loadBrandConnections(supabase: SupabaseClient, accountId: string): Promise<BrandConnections> {
  const { data, error } = await supabase
    .from("social_connections")
    .select("id, provider, metadata, access_token")
    .eq("account_id", accountId)
    .in("provider", ["facebook", "instagram"]);

  if (error) {
    throw new Error(`Could not load connections: ${error.message}`);
  }

  const rows = (data ?? []) as Array<{
    id: string;
    provider: Provider;
    metadata: Record<string, unknown> | null;
    access_token?: string | null;
  }>;

  const vaultIds = new Set<string>();
  if (rows.length) {
    const { data: vaultRows, error: vaultError } = await supabase
      .from("token_vault")
      .select("social_connection_id")
      .in("social_connection_id", rows.map((row) => row.id))
      .eq("token_type", "access");

    if (vaultError && !isSchemaMissingError(vaultError)) {
      throw new Error(`Could not check stored tokens: ${vaultError.message}`);
    }
    for (const row of (vaultRows ?? []) as Array<{ social_connection_id: string | null }>) {
      if (row.social_connection_id) vaultIds.add(row.social_connection_id);
    }
  }

  const connections: BrandConnections = {};
  for (const row of rows) {
    connections[row.provider] = {
      id: row.id,
      provider: row.provider,
      metadata: row.metadata ?? {},
      hasAccessToken: hasTokenValue(row.access_token) || vaultIds.has(row.id),
    };
  }
  return connections;
}

type ConnectionRef = { accountId: string; provider: Provider; connectionId: string };

type VaultRow = { social_connection_id: string; token_type: string; ciphertext: string; iv: string; tag: string; key_version: number };

/**
 * Saves a Facebook or Instagram connection.
 *
 * A reconnect leaves the working connection alone until the new one is stored:
 * tokens first, then the row in one update, and if either fails the old tokens
 * are put back. A first connection is written as needs_action and only activated
 * once its tokens are in the vault, so a failure part-way cannot publish.
 */
export async function saveProviderConnection(
  supabase: SupabaseClient,
  {
    accountId,
    provider,
    exchange,
    scopes,
  }: { accountId: string; provider: Provider; exchange: ProviderTokenExchange; scopes: string[] },
): Promise<SaveResult> {
  const metadata = exchange.metadata ?? {};
  const metadataEvaluation = evaluateConnectionMetadata(provider, metadata);
  const context = { accountId, provider };

  let expiresAt: string | null;
  try {
    expiresAt = await readPageTokenExpiry(exchange.accessToken);
  } catch (error) {
    logger.error("Meta refused the new Page token", toLoggableError(error), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  const fields = {
    platform_account_id: derivePlatformAccountId(provider, metadata),
    platform_account_name: exchange.displayName ?? null,
    scopes,
    token_expires_at: expiresAt,
    // The older expiry column is read when the new one is empty, so clear it.
    expires_at: null,
    metadata,
    display_name: exchange.displayName ?? null,
    last_synced_at: new Date().toISOString(),
    // Lets the Meta deletion and deauthorise callbacks find this connection.
    // Only written when known, so a failed lookup never erases a stored id.
    ...(exchange.metaUserId ? { meta_user_id: exchange.metaUserId } : {}),
  };
  const activeStatus = deriveConnectionReadiness({
    provider,
    storedStatus: "active",
    metadataComplete: metadataEvaluation.complete,
    hasAccessToken: true,
    expiresAt,
  }).status;

  const { data: existing, error: lookupError } = await supabase
    .from("social_connections")
    .select("id, metadata")
    .eq("account_id", accountId)
    .eq("provider", provider)
    .maybeSingle<{ id: string; metadata: Record<string, unknown> | null }>();

  if (lookupError) {
    logger.error("social_connections lookup failed", toLoggableError(lookupError), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  if (existing) {
    const ref = { ...context, connectionId: existing.id };
    const { data: before, error: snapshotError } = await supabase
      .from("token_vault")
      .select("social_connection_id, token_type, ciphertext, iv, tag, key_version")
      .eq("social_connection_id", existing.id);

    if (snapshotError) {
      logger.error("could not read the stored tokens before replacing them", toLoggableError(snapshotError), ref);
      return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
    }
    const snapshot = (before ?? []) as VaultRow[];
    const pageChanged = existing.metadata?.pageId !== metadata.pageId;

    if (!(await storeTokens(exchange, ref))) {
      await restoreTokens(supabase, snapshot, exchange, ref, pageChanged);
      return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
    }

    const { error: updateError } = await supabase
      .from("social_connections")
      // The token is in the vault now, so the older plain column is emptied.
      .update({ ...fields, status: activeStatus, access_token: null })
      .eq("id", existing.id)
      .eq("account_id", accountId);

    if (updateError) {
      logger.error("could not update the connection", toLoggableError(updateError), ref);
      await restoreTokens(supabase, snapshot, exchange, ref, pageChanged);
      return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
    }
    return { success: true };
  }

  const { data: connection, error: upsertError } = await supabase
    .from("social_connections")
    .upsert({ account_id: accountId, provider, status: "needs_action", ...fields }, { onConflict: "account_id,provider" })
    .select("id")
    .single();

  if (upsertError || !connection) {
    logger.error("social_connections upsert failed", toLoggableError(upsertError ?? "no row returned"), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  if (!(await storeTokens(exchange, { ...context, connectionId: connection.id }))) {
    return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
  }

  const { error: statusError } = await supabase
    .from("social_connections")
    .update({ status: activeStatus, access_token: null })
    .eq("id", connection.id)
    .eq("account_id", accountId);

  if (statusError) {
    logger.error("could not activate the connection", toLoggableError(statusError), { ...context, connectionId: connection.id });
    return { success: false, error: CONNECTION_SAVE_MESSAGES.activateFailed };
  }

  return { success: true };
}

/** Tokens live only in the token vault. False when they could not be stored. */
async function storeTokens(exchange: ProviderTokenExchange, ref: ConnectionRef): Promise<boolean> {
  try {
    await storeEncryptedToken(ref.connectionId, "access", exchange.accessToken);
    if (exchange.refreshToken) {
      await storeEncryptedToken(ref.connectionId, "refresh", exchange.refreshToken);
    }
    return true;
  } catch (error) {
    // The owner cannot fix a missing key, so they get a plain message and the
    // log names the cause (TOKEN_VAULT_KEY in Vercel and the edge function secrets).
    const keyMissing = error instanceof Error && /TOKEN_VAULT_KEY|encryption key/i.test(error.message);
    logger.error(
      keyMissing ? "token vault write failed: TOKEN_VAULT_KEY is missing or invalid" : "token vault write failed",
      toLoggableError(error),
      ref,
    );
    return false;
  }
}

/**
 * Puts the stored tokens back as they were before a failed reconnect: the old
 * ones restored, and any the reconnect added removed, so a disconnected
 * connection stays disconnected. Each write is tried twice. If one still fails
 * and the reconnect was to another Page, the connection is marked for
 * reconnection, as its token no longer matches the Page it names.
 */
async function restoreTokens(
  supabase: SupabaseClient,
  snapshot: VaultRow[],
  exchange: ProviderTokenExchange,
  ref: ConnectionRef,
  pageChanged: boolean,
): Promise<void> {
  let error: { message: string } | null = null;
  for (const tokenType of exchange.refreshToken ? ["access", "refresh"] : ["access"]) {
    const previous = snapshot.find((row) => row.token_type === tokenType);
    const write = async () =>
      previous
        ? await supabase.from("token_vault").upsert(previous, { onConflict: "social_connection_id,token_type" })
        : await supabase
            .from("token_vault")
            .delete()
            .eq("social_connection_id", ref.connectionId)
            .eq("token_type", tokenType);
    let written = await write();
    if (written.error) written = await write();
    error ??= written.error;
  }
  if (!error) return;
  logger.error("could not put the previous tokens back", toLoggableError(error), ref);
  if (!pageChanged) return;
  const { error: markError } = await supabase
    .from("social_connections")
    .update({ status: "needs_action" })
    .eq("id", ref.connectionId)
    .eq("account_id", ref.accountId);
  if (markError) logger.error("could not mark the connection for reconnection", toLoggableError(markError), ref);
}

/**
 * Deletes a platform's stored tokens and marks it needs_action (the Disconnect
 * button). The row stays, keeping its metadata and history for a reconnect.
 * 'disconnected' is not an allowed status (social_connections_status_check).
 */
export async function clearProviderTokens(
  supabase: SupabaseClient,
  accountId: string,
  provider: Provider | "gbp" | "linkedin" | "pinterest",
): Promise<SaveResult> {
  const failure = { success: false, error: CONNECTION_SAVE_MESSAGES.disconnectFailed };

  const { data: connections, error: lookupError } = await supabase
    .from("social_connections")
    .select("id")
    .eq("account_id", accountId)
    .eq("provider", provider);

  if (lookupError) {
    logger.error("disconnect lookup failed", toLoggableError(lookupError), { accountId, provider });
    return failure;
  }

  const connectionIds = ((connections ?? []) as Array<{ id: string }>).map((row) => row.id);
  if (!connectionIds.length) {
    return { success: true };
  }

  // token_vault has no account_id; the ids above are already brand-scoped.
  const { error: vaultError } = await supabase
    .from("token_vault")
    .delete()
    .in("social_connection_id", connectionIds);

  if (vaultError) {
    logger.error("disconnect token_vault delete failed", toLoggableError(vaultError), { accountId, provider });
    return failure;
  }

  const { error: updateError } = await supabase
    .from("social_connections")
    .update({
      status: "needs_action",
      access_token: null,
      refresh_token: null,
      token_expires_at: null,
      expires_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("account_id", accountId)
    .eq("provider", provider);

  if (updateError) {
    logger.error("disconnect update failed", toLoggableError(updateError), { accountId, provider });
    return failure;
  }

  return { success: true };
}

/** platform_account_id from the stored ids; 'default' when none is known. */
function derivePlatformAccountId(provider: Provider, metadata: Record<string, unknown>): string {
  const key = provider === "facebook" ? "pageId" : "igBusinessId";
  return typeof metadata[key] === "string" ? (metadata[key] as string) : "default";
}
