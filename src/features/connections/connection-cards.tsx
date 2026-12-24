import type { ReactNode } from "react";

import { ChangePageButton } from "@/features/connections/change-page-button";
import { ConnectionDisconnectButton } from "@/features/connections/connection-disconnect-button";
import { ConnectionOAuthButton } from "@/features/connections/connection-oauth-button";
import { ProviderCard } from "@/features/connections/provider-card";
import { cardState } from "@/lib/connections/card-state";
import { listConnectionSummaries } from "@/lib/connections/data";

const PROVIDER_LABELS = {
  facebook: "Facebook",
  instagram: "Instagram",
} as const;

interface ConnectionCardsProps {
  /** Owners only; the server actions enforce it too. */
  canManage: boolean;
  /**
   * The other providers' cards, at the end of the grid. Each renders nothing
   * unless the brand has it switched on.
   */
  children?: ReactNode;
}

export async function ConnectionCards({ canManage, children }: ConnectionCardsProps) {
  const connections = await listConnectionSummaries();
  // Facebook is the anchor: while it is connected, Instagram uses its Page and
  // the Page is changed from the Facebook card only.
  const facebookConnected = connections.some(
    (connection) => connection.provider === "facebook" && connection.hasAccessToken,
  );

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {connections.map((connection) => {
        const followsFacebookPage = connection.provider === "instagram" && facebookConnected;
        const notes =
          followsFacebookPage && canManage
            ? ["Uses the Page connected to Facebook. To change it, use Change Page on the Facebook card."]
            : [];

        return (
          <ProviderCard
            key={connection.provider}
            title={PROVIDER_LABELS[connection.provider]}
            state={cardState(connection.hasAccessToken, connection.status)}
            who={connection.displayName}
            lastPosted={connection}
            canManage={canManage}
            notes={notes}
          >
            <ConnectionOAuthButton provider={connection.provider} hasAccessToken={connection.hasAccessToken} />
            {connection.hasAccessToken && !followsFacebookPage ? <ChangePageButton provider={connection.provider} /> : null}
            {connection.hasAccessToken ? <ConnectionDisconnectButton provider={connection.provider} /> : null}
          </ProviderCard>
        );
      })}
      {children}
    </div>
  );
}
