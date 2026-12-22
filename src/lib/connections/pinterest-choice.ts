/**
 * Server-side hand-off between the Pinterest OAuth callback and the owner's
 * choice of default board. The same pattern as ./google-choice.ts: one
 * oauth_states row per pending choice (no schema change), holding the tokens
 * and the listed boards as one encrypted payload for 10 minutes. Until a board
 * is chosen nothing is written to social_connections or token_vault.
 */

import { randomBytes } from "crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { PINTEREST_BOARD_CHOICE_PATH, PINTEREST_PROVIDER } from "@/lib/connections/pinterest-messages";
import { createLogger } from "@/lib/logging";
import { PINTEREST_ID_PATTERN, type PinterestBoard } from "@/lib/platform-send/pinterest/api";
import { decrypt, encrypt } from "@/lib/token-vault";

const logger = createLogger("connections");

export const PINTEREST_BOARD_CHOICE_TTL_MS = 10 * 60 * 1000;

/** base64url of 32 random bytes. Anything else is refused before a query runs. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const boardSchema = z.object({
  id: z.string().regex(PINTEREST_ID_PATTERN),
  name: z.string().min(1),
  privacy: z.string().nullable(),
});

const payloadSchema = z.object({
  version: z.literal(1),
  userId: z.string().min(1),
  accountId: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  /** When the access token expires. */
  expiresAt: z.string().min(1),
  refreshTokenExpiresAt: z.string().nullable(),
  scopes: z.array(z.string()),
  account: z.object({
    id: z.string().nullable(),
    username: z.string().min(1),
    accountType: z.string().nullable(),
  }),
  /** Not every board could be listed. */
  incomplete: z.boolean(),
  /** The brand's default board now, if it has one. */
  currentBoardId: z.string().nullable(),
  boards: z.array(boardSchema).min(1),
});

const encryptedSchema = z.object({
  ciphertext: z.string().min(1),
  iv: z.string().min(1),
  tag: z.string().min(1),
  keyVersion: z.number().int().positive(),
});

export type PinterestBoardChoicePayload = z.infer<typeof payloadSchema>;

export interface PendingPinterestBoardChoice {
  rowId: string;
  expiresAt: string;
  payload: PinterestBoardChoicePayload;
}

export type PinterestBoardChoiceFailure = "not_found" | "invalid" | "forbidden" | "used" | "expired" | "lookup_failed";

export type ReadPinterestBoardChoiceResult =
  | { ok: true; choice: PendingPinterestBoardChoice }
  | { ok: false; reason: PinterestBoardChoiceFailure };

interface ChoiceRow {
  id: string;
  provider: string;
  account_id: string | null;
  auth_code: string | null;
  used_at: string | null;
  expires_at: string | null;
  created_by: string | null;
}

/**
 * Stores a pending choice and returns its reference. Throws when the payload
 * cannot be encrypted (for example TOKEN_VAULT_KEY missing) or the insert fails.
 */
export async function createPinterestBoardChoice(
  supabase: SupabaseClient,
  input: Omit<PinterestBoardChoicePayload, "version">,
): Promise<string> {
  const payload: PinterestBoardChoicePayload = payloadSchema.parse({ version: 1, ...input });
  const token = randomBytes(32).toString("base64url");
  const sealed = JSON.stringify(encrypt(JSON.stringify(payload)));

  const { error } = await supabase.from("oauth_states").insert({
    state: token,
    provider: PINTEREST_PROVIDER,
    account_id: payload.accountId,
    created_by: payload.userId,
    redirect_to: PINTEREST_BOARD_CHOICE_PATH,
    auth_code: sealed,
    expires_at: new Date(Date.now() + PINTEREST_BOARD_CHOICE_TTL_MS).toISOString(),
  });

  if (error) {
    throw new Error(`Could not store the board choice: ${error.message}`);
  }
  return token;
}

/**
 * Reads a pending choice for the signed-in user. Only rows in brands they own
 * are looked at; the row's created_by must be the signed-in user, and the
 * decrypted payload must name the same user and brand as the row. An expired
 * row has its payload (the Pinterest tokens) dropped on the spot.
 */
export async function readPinterestBoardChoice(
  supabase: SupabaseClient,
  { token, userId, ownedAccountIds }: { token: string; userId: string; ownedAccountIds: string[] },
): Promise<ReadPinterestBoardChoiceResult> {
  const refuse = (reason: PinterestBoardChoiceFailure): ReadPinterestBoardChoiceResult => ({ ok: false, reason });

  if (!TOKEN_PATTERN.test(token) || !ownedAccountIds.length) {
    return refuse("not_found");
  }

  const { data, error } = await supabase
    .from("oauth_states")
    .select("id, provider, account_id, auth_code, used_at, expires_at, created_by")
    .eq("state", token)
    .eq("provider", PINTEREST_PROVIDER)
    .eq("redirect_to", PINTEREST_BOARD_CHOICE_PATH)
    .in("account_id", ownedAccountIds)
    .maybeSingle<ChoiceRow>();

  if (error) {
    return refuse("lookup_failed");
  }
  if (!data) {
    return refuse("not_found");
  }
  if (data.used_at) {
    return refuse("used");
  }
  if (!data.account_id) {
    return refuse("invalid");
  }

  if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) {
    // Expired: drop the encrypted Pinterest tokens now rather than leaving them
    // for the retention cron.
    if (data.auth_code) {
      await dropPayload(supabase, data.id, data.account_id);
    }
    return refuse("expired");
  }

  if (!data.auth_code) {
    return refuse("invalid");
  }
  const payload = openPayload(data.auth_code);
  if (!payload) {
    return refuse("invalid");
  }
  // Bound to the person who logged in. A row without created_by matches nobody.
  if (data.created_by !== userId || payload.userId !== userId || payload.accountId !== data.account_id) {
    return refuse("forbidden");
  }

  return { ok: true, choice: { rowId: data.id, expiresAt: data.expires_at, payload } };
}

/** Best effort: a failure leaves the payload for the retention cron, and is logged. */
async function dropPayload(supabase: SupabaseClient, rowId: string, accountId: string): Promise<void> {
  const { error } = await supabase
    .from("oauth_states")
    .update({ auth_code: null })
    .eq("id", rowId)
    .eq("account_id", accountId)
    .is("used_at", null);

  if (error) {
    logger.warn("could not clear an expired board choice", { accountId, message: error.message });
  }
}

/**
 * Marks the choice used and drops its encrypted payload in one conditional
 * update, only on the row started by the user readPinterestBoardChoice
 * checked. True only for the one request that wins; a double submit, a replay
 * or an expired row gets false. Throws when the update itself fails.
 *
 * Also how a refused choice is discarded: once claimed, the tokens are gone.
 */
export async function claimPinterestBoardChoice(
  supabase: SupabaseClient,
  choice: PendingPinterestBoardChoice,
): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("oauth_states")
    .update({ used_at: now, auth_code: null })
    .eq("id", choice.rowId)
    .eq("account_id", choice.payload.accountId)
    .eq("created_by", choice.payload.userId)
    .is("used_at", null)
    .gt("expires_at", now)
    .select("id");

  if (error) {
    throw new Error(`Could not claim the board choice: ${error.message}`);
  }
  return Array.isArray(data) && data.length === 1;
}

function openPayload(sealed: string): PinterestBoardChoicePayload | null {
  try {
    const encrypted = encryptedSchema.parse(JSON.parse(sealed));
    const parsed = payloadSchema.safeParse(JSON.parse(decrypt(encrypted)));
    return parsed.success ? parsed.data : null;
  } catch {
    // Wrong key, tampered ciphertext or malformed JSON: never trusted.
    return null;
  }
}

/** The chosen board, only if it was one of those listed for this choice. */
export function findChosenPinterestBoard(
  choice: PendingPinterestBoardChoice,
  boardId: string,
): PinterestBoard | null {
  return choice.payload.boards.find((board) => board.id === boardId) ?? null;
}
