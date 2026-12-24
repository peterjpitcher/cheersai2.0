import { requireAuthContext } from "@/lib/auth/server";
import { activeBrandHasGooglePosts } from "@/lib/connections/google-access";
import { activeBrandHasLinkedIn } from "@/lib/connections/linkedin-access";
import { activeBrandHasPinterest } from "@/lib/connections/pinterest-access";
import { tryCreateServiceSupabaseClient } from "@/lib/supabase/service";
import { isSchemaMissingError } from "@/lib/supabase/errors";
import type { MetaPlatform } from '@/lib/platforms/registry';

export interface ConnectionDiagnostic {
  provider: MetaPlatform | "gbp" | "linkedin" | "pinterest";
  status: "active" | "expiring" | "needs_action";
  displayName: string | null;
  accessTokenPreview: string | null;
  refreshTokenPreview: string | null;
  expiresAt: string | null;
  lastSyncedAt: string | null;
  updatedAt: string | null;
  metadata: Record<string, unknown> | null;
}

type ConnectionRow = {
  id: string;
  provider: MetaPlatform | "gbp" | "linkedin" | "pinterest";
  status: string | null;
  display_name: string | null;
  token_expires_at: string | null;
  last_synced_at: string | null;
  updated_at: string | null;
  metadata: Record<string, unknown> | null;
};

export async function listConnectionDiagnostics(): Promise<ConnectionDiagnostic[]> {
  const ctx = await requireAuthContext();
  const { accountId } = ctx;
  const supabase = tryCreateServiceSupabaseClient();

  if (!supabase) {
    return [];
  }

  try {
    const { data, error } = await supabase
      .from("social_connections")
      .select(
        "id, provider, status, display_name, token_expires_at, last_synced_at, updated_at, metadata",
      )
      .eq("account_id", accountId)
      .order("provider")
      .returns<ConnectionRow[]>();

    if (error) {
      if (isSchemaMissingError(error)) {
        return [];
      }
      throw error;
    }

    // A stored Google row is shown only to brands with the googlePosts switch (decision D10).
    const rows = (data ?? []).filter(
      (row) =>
        (row.provider !== "gbp" || activeBrandHasGooglePosts(ctx)) &&
        (row.provider !== "linkedin" || activeBrandHasLinkedIn(ctx)) &&
        (row.provider !== "pinterest" || activeBrandHasPinterest(ctx)),
    );

    // Only whether a token is held: nothing of the token itself is read.
    const stored = new Set<string>();
    if (rows.length) {
      const { data: vaultRows, error: vaultError } = await supabase
        .from("token_vault")
        .select("social_connection_id, token_type")
        .in("social_connection_id", rows.map((row) => row.id));
      if (vaultError) throw vaultError;
      for (const entry of (vaultRows ?? []) as Array<{ social_connection_id: string; token_type: string }>) {
        stored.add(`${entry.social_connection_id}/${entry.token_type}`);
      }
    }

    return rows.map((row) => ({
      provider: row.provider,
      status: normaliseStatus(row.status),
      displayName: row.display_name,
      accessTokenPreview: stored.has(`${row.id}/access`) ? "Stored" : null,
      refreshTokenPreview: stored.has(`${row.id}/refresh`) ? "Stored" : null,
      expiresAt: row.token_expires_at,
      lastSyncedAt: row.last_synced_at,
      updatedAt: row.updated_at,
      metadata: row.metadata ?? null,
    }));
  } catch (error) {
    if (isSchemaMissingError(error)) {
      return [];
    }
    throw error;
  }
}

function normaliseStatus(status: string | null | undefined): ConnectionDiagnostic["status"] {
  if (status === "active" || status === "expiring" || status === "needs_action") {
    return status;
  }
  return "needs_action";
}
