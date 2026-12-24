import type { SupabaseClient } from "@supabase/supabase-js";

export type OAuthStateClaim = { status: "claimed" | "used" } | { status: "error"; error: unknown };

/**
 * Use a sign-in state once. The row is marked used only while it is still
 * unused, so of two callbacks carrying the same state only one goes ahead.
 */
export async function claimOAuthState(
  supabase: SupabaseClient,
  state: { id: string; accountId: string | null; userId: string },
): Promise<OAuthStateClaim> {
  let query = supabase
    .from("oauth_states")
    .update({ used_at: new Date().toISOString() })
    .eq("id", state.id)
    .eq("created_by", state.userId);
  if (state.accountId) query = query.eq("account_id", state.accountId);
  const { data, error } = await query.is("used_at", null).select("id");
  if (error) return { status: "error", error };
  return { status: data?.length ? "claimed" : "used" };
}
