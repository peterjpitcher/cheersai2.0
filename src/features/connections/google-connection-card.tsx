import type { ReactElement } from "react";

import { ConnectionDisconnectButton } from "@/features/connections/connection-disconnect-button";
import { ConnectionOAuthButton } from "@/features/connections/connection-oauth-button";
import { ProviderCard } from "@/features/connections/provider-card";
import { requireAuthContext } from "@/lib/auth/server";
import { cardState } from "@/lib/connections/card-state";
import { getGoogleConnectionSummary } from "@/lib/connections/google-data";
import { GOOGLE_CONNECT_MESSAGES } from "@/lib/connections/google-messages";
import { readLastPosted } from "@/lib/connections/last-posted";

interface GoogleConnectionCardProps {
  /** Owners only; the server actions enforce it too. */
  canManage: boolean;
}

/**
 * The Google card on the Connections page. Renders nothing for a brand
 * without Google posting switched on: the summary is null for it, whatever
 * is stored.
 */
export async function GoogleConnectionCard({ canManage }: GoogleConnectionCardProps): Promise<ReactElement | null> {
  const summary = await getGoogleConnectionSummary();
  if (!summary) {
    return null;
  }
  const { accountId } = await requireAuthContext();
  const stored = summary.hasAccessToken || summary.hasRefreshToken;

  return (
    <ProviderCard
      title="Google"
      state={cardState(stored, summary.status)}
      who={summary.locationTitle ?? "Your Google business profile"}
      lastPosted={await readLastPosted(accountId, "gbp")}
      canManage={canManage}
      notes={[
        ...(summary.configured ? [] : [GOOGLE_CONNECT_MESSAGES.notSetUp]),
        "One location is linked. To use a different one, connect again and choose it.",
      ]}
    >
      {summary.configured ? <ConnectionOAuthButton provider="gbp" hasAccessToken={stored} /> : null}
      {stored ? <ConnectionDisconnectButton provider="gbp" /> : null}
    </ProviderCard>
  );
}
