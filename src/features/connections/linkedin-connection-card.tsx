import type { ReactElement } from 'react';

import { ConnectionDisconnectButton } from '@/features/connections/connection-disconnect-button';
import { ConnectionOAuthButton } from '@/features/connections/connection-oauth-button';
import { ProviderCard } from '@/features/connections/provider-card';
import { requireAuthContext } from '@/lib/auth/server';
import { cardState } from '@/lib/connections/card-state';
import { readLastPosted } from '@/lib/connections/last-posted';
import { getLinkedInConnectionSummary } from '@/lib/connections/linkedin-data';
import { LINKEDIN_CONNECT_MESSAGES } from '@/lib/connections/linkedin-messages';
import { formatUkDate } from '@/lib/utils/date';

/** The LinkedIn card. Renders nothing for a brand without LinkedIn switched on. */
export async function LinkedInConnectionCard({ canManage }: { canManage: boolean }): Promise<ReactElement | null> {
  const summary = await getLinkedInConnectionSummary();
  if (!summary) return null;
  const { accountId } = await requireAuthContext();

  const notes: string[] = summary.configured ? [] : [LINKEDIN_CONNECT_MESSAGES.notSetUp];
  if (summary.hasAccessToken && !summary.hasRefreshToken && summary.tokenExpiresAt) {
    notes.push(`Reconnect by ${formatUkDate(new Date(summary.tokenExpiresAt))}.`);
  }

  return (
    <ProviderCard
      title="LinkedIn"
      state={cardState(summary.hasAccessToken, summary.status)}
      who={summary.organisationName ?? 'Your company page'}
      lastPosted={await readLastPosted(accountId, 'linkedin')}
      canManage={canManage}
      notes={notes}
    >
      {summary.configured ? <ConnectionOAuthButton provider="linkedin" hasAccessToken={summary.hasAccessToken} /> : null}
      {summary.hasAccessToken ? <ConnectionDisconnectButton provider="linkedin" /> : null}
    </ProviderCard>
  );
}
