/**
 * Whether a Meta Ads sign-in can open an ad account. Used before a reconnect or
 * a disconnect would leave running campaigns with nothing able to pause them.
 * Server only.
 */

import { metaGet } from "@/lib/connections/token-exchange";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { getMetaAdAccountTokens, MetaAdTokenDecryptError } from "@/lib/meta/ad-account-tokens";
import { getMetaGraphApiBase } from "@/lib/meta/graph";
import type { createServiceSupabaseClient } from "@/lib/supabase/service";

const logger = createLogger("connections");

/** Meta's "try again later" and rate-limit codes: not an answer about access. */
const BUSY_CODES = new Set([1, 2, 4, 17, 341, 613, 80004]);

export type AdAccountAccess = "yes" | "no" | "unknown";

export async function adAccountOpens(metaAccountId: string, accessToken: string): Promise<AdAccountAccess> {
  try {
    const params = new URLSearchParams({ fields: "id", access_token: accessToken });
    const account = await metaGet(`${getMetaGraphApiBase()}/${metaAccountId}?${params.toString()}`);
    if (account.ok) return typeof account.json?.id === "string" ? "yes" : "unknown";
    const code = (account.json?.error as { code?: number } | undefined)?.code;
    return account.status >= 500 || (code !== undefined && BUSY_CODES.has(code)) ? "unknown" : "no";
  } catch (error) {
    logger.warn("ad account could not be checked", { reason: toLoggableError(error).message });
    return "unknown";
  }
}

/** The same question of the saved sign-in. "no" when there is none, or it cannot be read. */
export async function storedTokenOpens(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
  metaAccountId: string,
): Promise<AdAccountAccess> {
  let accessToken: string | null;
  try {
    ({ accessToken } = await getMetaAdAccountTokens(supabase, accountId));
  } catch (error) {
    logger.error("saved Meta Ads token could not be loaded", toLoggableError(error), { accountId });
    return error instanceof MetaAdTokenDecryptError ? "no" : "unknown";
  }
  if (!accessToken || !metaAccountId) return "no";
  return adAccountOpens(metaAccountId, accessToken);
}
