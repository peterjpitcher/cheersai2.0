import type { ReactElement } from 'react';

import { ConnectionDisconnectButton } from '@/features/connections/connection-disconnect-button';
import { ConnectionOAuthButton } from '@/features/connections/connection-oauth-button';
import { ProviderCard } from '@/features/connections/provider-card';
import { requireAuthContext } from '@/lib/auth/server';
import { cardState } from '@/lib/connections/card-state';
import { readLastPosted } from '@/lib/connections/last-posted';
import { getPinterestConnectionSummary } from '@/lib/connections/pinterest-data';

/** The Pinterest card. Renders nothing for a brand without Pinterest switched on. */
export async function PinterestConnectionCard({ canManage }: { canManage: boolean }): Promise<ReactElement | null> {
  const summary = await getPinterestConnectionSummary();
  if (!summary) return null;
  const { accountId } = await requireAuthContext();

  const notes: string[] = [];
  if (summary.hasAccessToken) notes.push(`Default board: ${summary.boardName ?? 'none chosen'}`);

  return (
    <ProviderCard
      title="Pinterest"
      state={cardState(summary.hasAccessToken, summary.status)}
      who={summary.accountName ?? 'Your Pinterest account'}
      lastPosted={await readLastPosted(accountId, 'pinterest')}
      canManage={canManage}
      available={summary.configured}
      notes={notes}
    >
      {summary.configured ? <ConnectionOAuthButton provider="pinterest" hasAccessToken={summary.hasAccessToken} /> : null}
      {summary.configured && summary.status === 'active' ? (
        // Signing in again is how the boards are listed; the chooser marks the current one.
        <ConnectionOAuthButton provider="pinterest" hasAccessToken label="Change board" />
      ) : null}
      {summary.hasAccessToken ? <ConnectionDisconnectButton provider="pinterest" /> : null}
    </ProviderCard>
  );
}
