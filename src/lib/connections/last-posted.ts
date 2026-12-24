/**
 * When something last went out to Google, LinkedIn or Pinterest, for their
 * cards. Facebook and Instagram read their own (./data.ts). Service-role
 * client, as these tables grant nothing to signed-in users.
 */

import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { createServiceSupabaseClient } from "@/lib/supabase/service";

const logger = createLogger("connections");

export interface LastPosted {
  lastPublishedAt?: string;
  /** Set when it could not be read, so the screen says so. */
  lastPublishedUnknown?: boolean;
}

export async function readLastPosted(accountId: string, provider: "gbp" | "linkedin" | "pinterest"): Promise<LastPosted> {
  try {
    const supabase = createServiceSupabaseClient();
    let query = supabase
      .from(provider === "gbp" ? "gbp_posts" : "platform_send_jobs")
      .select("sent_at")
      .eq("account_id", accountId)
      .eq("state", "sent");
    if (provider !== "gbp") query = query.eq("platform", provider);
    const { data, error } = await query.order("sent_at", { ascending: false }).limit(1);
    if (error) throw new Error(error.message);
    return { lastPublishedAt: (data?.[0] as { sent_at: string | null } | undefined)?.sent_at ?? undefined };
  } catch (error) {
    logger.error(`last post time for ${provider} could not be read`, toLoggableError(error));
    return { lastPublishedUnknown: true };
  }
}
