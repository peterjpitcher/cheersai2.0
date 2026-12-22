/**
 * Saving a brand's Pinterest connection once a default board has been chosen,
 * and reading and writing its tokens. Plain server module, not a "use server"
 * file, so none of it is callable from the browser. Modelled on
 * ./google-persist.ts.
 *
 * Service-role client throughout: every social_connections query carries
 * .eq("account_id", accountId); token_vault has no account_id and is reached
 * only through the brand's own connection id.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { CONNECTION_SAVE_MESSAGES } from "@/lib/connections/messages";
import { PINTEREST_PROVIDER, PINTEREST_SCOPES } from "@/lib/connections/pinterest-messages";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { decrypt, encrypt, type EncryptedPayload } from "@/lib/token-vault";

const logger = createLogger("connections");

type SaveResult = { success: boolean; error?: string };
type TokenType = "access" | "refresh";

export interface PinterestConnectionTokens {
  accessToken: string;
  refreshToken: string;
  /** When the access token expires. */
  expiresAt: string;
  refreshTokenExpiresAt: string | null;
  scopes: string[];
}

export interface PinterestConnectionChoice {
  account: { id: string | null; username: string; accountType: string | null };
  board: { id: string; name: string };
  tokens: PinterestConnectionTokens;
}

interface VaultRow {
  token_type: TokenType;
  ciphertext: string;
  iv: string;
  tag: string;
  key_version: number;
}

/** Routing details only. `connectedAt` is rewritten on every save. */
export function buildPinterestConnectionMetadata(
  { account, board, tokens }: PinterestConnectionChoice,
  connectedAt: string = new Date().toISOString(),
): Record<string, string | null> {
  return {
    defaultBoardId: board.id,
    defaultBoardName: board.name,
    connectedAt,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    accountType: account.accountType,
  };
}

/** Stores the account, the default board and both tokens. */
export async function savePinterestConnection(
  supabase: SupabaseClient,
  { accountId, ...choice }: PinterestConnectionChoice & { accountId: string },
): Promise<SaveResult> {
  const { account, tokens } = choice;
  const context = { accountId, provider: PINTEREST_PROVIDER };

  // Encrypt first: a missing or invalid TOKEN_VAULT_KEY fails here, before anything is written.
  let sealed: Record<TokenType, EncryptedPayload>;
  try {
    sealed = { access: encrypt(tokens.accessToken), refresh: encrypt(tokens.refreshToken) };
  } catch (error) {
    logger.error("Pinterest tokens could not be encrypted: check TOKEN_VAULT_KEY", toLoggableError(error), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
  }

  const fields = {
    platform_account_id: account.id ?? account.username,
    platform_account_name: account.username,
    display_name: account.username,
    metadata: buildPinterestConnectionMetadata(choice),
    scopes: tokens.scopes.length ? tokens.scopes : [...PINTEREST_SCOPES],
    token_expires_at: tokens.expiresAt,
  };

  const { data: existing, error: lookupError } = await supabase
    .from("social_connections")
    .select("id")
    .eq("account_id", accountId)
    .eq("provider", PINTEREST_PROVIDER)
    .maybeSingle<{ id: string }>();

  if (lookupError) {
    logger.error("Pinterest connection lookup failed", toLoggableError(lookupError), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  return existing
    ? replaceConnection(supabase, { accountId, connectionId: existing.id, fields, sealed })
    : createConnection(supabase, { accountId, fields, sealed });
}

/** First connection: a new row, removed again if its tokens cannot be stored. */
async function createConnection(
  supabase: SupabaseClient,
  {
    accountId,
    fields,
    sealed,
  }: { accountId: string; fields: Record<string, unknown>; sealed: Record<TokenType, EncryptedPayload> },
): Promise<SaveResult> {
  const context = { accountId, provider: PINTEREST_PROVIDER };

  const { data: created, error: insertError } = await supabase
    .from("social_connections")
    .insert({ account_id: accountId, provider: PINTEREST_PROVIDER, status: "needs_action", ...fields })
    .select("id")
    .single<{ id: string }>();

  if (insertError || !created) {
    logger.error("Pinterest connection insert failed", toLoggableError(insertError ?? "no row returned"), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  const undo = async (): Promise<void> => {
    const { error: vaultError } = await supabase.from("token_vault").delete().eq("social_connection_id", created.id);
    const { error: rowError } = await supabase
      .from("social_connections")
      .delete()
      .eq("id", created.id)
      .eq("account_id", accountId);
    if (vaultError || rowError) {
      // Left as needs_action without usable tokens: nothing can publish through it.
      logger.error("could not remove a half-saved Pinterest connection", toLoggableError(vaultError ?? rowError), {
        ...context,
        connectionId: created.id,
      });
    }
  };

  const stored = await writeVault(supabase, created.id, sealed);
  if (stored) {
    logger.error("Pinterest token vault write failed", toLoggableError(stored), { ...context, connectionId: created.id });
    await undo();
    return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
  }

  const { error: activateError } = await supabase
    .from("social_connections")
    .update({ status: "active" })
    .eq("id", created.id)
    .eq("account_id", accountId);

  if (activateError) {
    logger.error("could not activate the Pinterest connection", toLoggableError(activateError), {
      ...context,
      connectionId: created.id,
    });
    await undo();
    return { success: false, error: CONNECTION_SAVE_MESSAGES.activateFailed };
  }

  return { success: true };
}

/**
 * Reconnect or change of board. Tokens first, then the row in one update;
 * if either fails the tokens that were there before are put back, so the
 * previous connection keeps working.
 */
async function replaceConnection(
  supabase: SupabaseClient,
  {
    accountId,
    connectionId,
    fields,
    sealed,
  }: {
    accountId: string;
    connectionId: string;
    fields: Record<string, unknown>;
    sealed: Record<TokenType, EncryptedPayload>;
  },
): Promise<SaveResult> {
  const context = { accountId, provider: PINTEREST_PROVIDER, connectionId };

  const { data: before, error: snapshotError } = await supabase
    .from("token_vault")
    .select("token_type, ciphertext, iv, tag, key_version")
    .eq("social_connection_id", connectionId);

  if (snapshotError) {
    logger.error("could not read the stored Pinterest tokens before replacing them", toLoggableError(snapshotError), context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }
  const snapshot = (before ?? []) as VaultRow[];

  const stored = await writeVault(supabase, connectionId, sealed);
  if (stored) {
    logger.error("Pinterest token vault write failed", toLoggableError(stored), context);
    await restoreVault(supabase, connectionId, snapshot, context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.secureStoreFailed };
  }

  const { data: updated, error: updateError } = await supabase
    .from("social_connections")
    .update({ ...fields, status: "active" })
    .eq("id", connectionId)
    .eq("account_id", accountId)
    .select("id");

  if (updateError || !Array.isArray(updated) || updated.length !== 1) {
    logger.error("Pinterest connection update failed", toLoggableError(updateError ?? "no row updated"), context);
    await restoreVault(supabase, connectionId, snapshot, context);
    return { success: false, error: CONNECTION_SAVE_MESSAGES.saveFailed };
  }

  // Two board changes for the same brand can overlap (two tabs, two
  // choices). There is no transaction across the vault and the row, so one
  // save's tokens could end up beside the other's board. Check that the
  // tokens now stored are the ones this save wrote; if they are not, another
  // save got in between, and the connection is put out of use rather than left
  // looking healthy with credentials that may belong to a different login.
  const raced = await vaultDiffersFrom(supabase, connectionId, sealed);
  if (raced) {
    logger.warn("Pinterest connection saved twice at once: marked for reconnection", context);
    const { error: markError } = await supabase
      .from("social_connections")
      .update({ status: "needs_action" })
      .eq("id", connectionId)
      .eq("account_id", accountId);
    if (markError) {
      logger.error("could not mark a raced Pinterest connection for reconnection", toLoggableError(markError), context);
    }
    return { success: false, error: PINTEREST_SAVE_RACED_MESSAGE };
  }

  return { success: true };
}

/** Shown when two saves for the same brand overlapped. */
export const PINTEREST_SAVE_RACED_MESSAGE =
  "This Pinterest connection was being changed in another window at the same time, so it was not saved. Please click Connect again.";

/**
 * True when the stored tokens are not the ones just written (or cannot be
 * read, which is treated the same way: fail closed).
 */
async function vaultDiffersFrom(
  supabase: SupabaseClient,
  connectionId: string,
  sealed: Record<TokenType, EncryptedPayload>,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("token_vault")
    .select("token_type, ciphertext, iv")
    .eq("social_connection_id", connectionId);
  if (error) return true;
  const rows = (data ?? []) as Array<Pick<VaultRow, "token_type" | "ciphertext" | "iv">>;
  return (["access", "refresh"] as const).some((tokenType) => {
    const row = rows.find((candidate) => candidate.token_type === tokenType);
    return !row || row.ciphertext !== sealed[tokenType].ciphertext || row.iv !== sealed[tokenType].iv;
  });
}

/** Upserts both tokens. Returns the error, or null when both are stored. */
async function writeVault(
  supabase: SupabaseClient,
  connectionId: string,
  sealed: Record<TokenType, EncryptedPayload>,
): Promise<unknown> {
  for (const tokenType of ["access", "refresh"] as const) {
    const error = await upsertVaultRow(supabase, connectionId, {
      token_type: tokenType,
      ciphertext: sealed[tokenType].ciphertext,
      iv: sealed[tokenType].iv,
      tag: sealed[tokenType].tag,
      key_version: sealed[tokenType].keyVersion,
    });
    if (error) return error;
  }
  return null;
}

async function upsertVaultRow(supabase: SupabaseClient, connectionId: string, row: VaultRow): Promise<unknown> {
  const { error } = await supabase
    .from("token_vault")
    .upsert({ social_connection_id: connectionId, ...row }, { onConflict: "social_connection_id,token_type" });
  return error ?? null;
}

/** Best effort: puts back the tokens held before a failed replace, and removes any that were not there. */
async function restoreVault(
  supabase: SupabaseClient,
  connectionId: string,
  snapshot: VaultRow[],
  context: Record<string, unknown>,
): Promise<void> {
  for (const tokenType of ["access", "refresh"] as const) {
    const previous = snapshot.find((row) => row.token_type === tokenType);
    const error = previous
      ? await upsertVaultRow(supabase, connectionId, previous)
      : (
          await supabase
            .from("token_vault")
            .delete()
            .eq("social_connection_id", connectionId)
            .eq("token_type", tokenType)
        ).error;
    if (error) {
      logger.error("could not put back the previous Pinterest tokens", toLoggableError(error), { ...context, tokenType });
    }
  }
}

/** Reads and decrypts one stored token. Null when no row is stored; throws on a query or decrypt failure. */
export async function readPinterestVaultToken(
  supabase: SupabaseClient,
  connectionId: string,
  tokenType: TokenType,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("token_vault")
    .select("ciphertext, iv, tag, key_version")
    .eq("social_connection_id", connectionId)
    .eq("token_type", tokenType)
    .maybeSingle<Omit<VaultRow, "token_type">>();

  if (error) {
    throw new Error(`token_vault lookup failed: ${error.message}`);
  }
  if (!data) return null;
  return decrypt({ ciphertext: data.ciphertext, iv: data.iv, tag: data.tag, keyVersion: data.key_version });
}

/** Encrypts and stores one token for an existing connection. Throws on failure. */
export async function writePinterestVaultToken(
  supabase: SupabaseClient,
  connectionId: string,
  tokenType: TokenType,
  plaintext: string,
): Promise<void> {
  const sealed = encrypt(plaintext);
  const error = await upsertVaultRow(supabase, connectionId, {
    token_type: tokenType,
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    tag: sealed.tag,
    key_version: sealed.keyVersion,
  });
  if (error) {
    throw toLoggableError(error);
  }
}

/** The board chosen at connection time. Null when the brand has none; throws when the lookup fails. */
export async function readPinterestDefaultBoardId(
  supabase: SupabaseClient,
  accountId: string,
  connectionId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("social_connections")
    .select("metadata")
    .eq("id", connectionId)
    .eq("account_id", accountId)
    .eq("provider", PINTEREST_PROVIDER)
    .maybeSingle<{ metadata: Record<string, unknown> | null }>();
  if (error) {
    throw new Error(`Pinterest default board lookup failed: ${error.message}`);
  }
  const boardId = data?.metadata?.defaultBoardId;
  return typeof boardId === "string" && boardId.length > 0 ? boardId : null;
}
