/**
 * One Meta sign-in keeps both connections fresh. The Facebook login already asks
 * for the Instagram permissions, so a connected Instagram on the same Page is
 * saved again from it. Server only.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { FACEBOOK_SCOPE_LIST } from "@/lib/connections/oauth";
import { canPostToInstagram, type ManagedPage } from "@/lib/connections/page-selection";
import { linkedPageIdFor, saveProviderConnection, type BrandConnections } from "@/lib/connections/persist";
import { buildPageConnection, canPublishToInstagram } from "@/lib/connections/token-exchange";

const INSTAGRAM_POSTING = ["instagram_basic", "instagram_content_publish"];

/**
 * `skipped`: Instagram is not connected, or is on another Page. `failed`: it is
 * on this Page but the sign-in cannot be shown to post to the same account, so
 * it is left exactly as it was and the owner is told.
 */
export async function refreshInstagramFromFacebook(
  supabase: SupabaseClient,
  {
    accountId,
    page,
    grantedScopes,
    metaUserId,
    connections,
  }: {
    accountId: string;
    page: ManagedPage;
    grantedScopes: string[];
    metaUserId: string | null;
    /** As they were before Facebook was saved. */
    connections: BrandConnections;
  },
): Promise<"skipped" | "refreshed" | "failed"> {
  const samePage = linkedPageIdFor("facebook", connections) === page.id;
  const allowed = INSTAGRAM_POSTING.every((permission) => grantedScopes.includes(permission));
  if (!samePage) return "skipped";

  const storedId = connections.instagram?.metadata.igBusinessId;
  if (!allowed || !canPostToInstagram(page) || !page.instagram || !page.accessToken || page.instagram.id !== storedId) {
    return "failed";
  }
  if (!(await canPublishToInstagram(page.instagram.id, page.accessToken))) return "failed";

  const saved = await saveProviderConnection(supabase, {
    accountId,
    provider: "instagram",
    exchange: buildPageConnection("instagram", page, { metaUserId }),
    scopes: [...FACEBOOK_SCOPE_LIST],
  });
  return saved.success ? "refreshed" : "failed";
}
