import type { ReactElement } from 'react';

import { ConnectionDisconnectButton } from '@/features/connections/connection-disconnect-button';
import { ConnectionOAuthButton } from '@/features/connections/connection-oauth-button';
import { getLinkedInConnectionSummary } from '@/lib/connections/linkedin-data';
import { LINKEDIN_CONNECT_MESSAGES } from '@/lib/connections/linkedin-messages';
import { formatUkDate } from '@/lib/utils/date';

const STATUS_STYLES = {
  active: 'bg-emerald-100 text-emerald-700',
  expiring: 'bg-amber-100 text-amber-700',
  needs_action: 'bg-rose-100 text-rose-700',
} as const;

/** The LinkedIn card. Renders nothing for a brand without LinkedIn switched on. */
export async function LinkedInConnectionCard({ canManage }: { canManage: boolean }): Promise<ReactElement | null> {
  const summary = await getLinkedInConnectionSummary();
  if (!summary) return null;

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <span className={`inline-block rounded-full px-3 py-1 text-xs font-semibold capitalize ${STATUS_STYLES[summary.status]}`}>
        {summary.hasAccessToken ? summary.status.replace('_', ' ') : 'Not connected'}
      </span>
      <h3 className="mt-4 text-lg font-semibold text-slate-900">LinkedIn</h3>
      <p className="text-sm text-slate-600">{summary.organisationName ?? 'Your company page'}</p>

      {!summary.configured ? (
        <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700">
          {LINKEDIN_CONNECT_MESSAGES.notSetUp}
        </p>
      ) : null}

      <dl className="mt-4 space-y-2 text-xs text-slate-500">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <dt>Access</dt>
          <dd className="text-right">
            {!summary.hasAccessToken
              ? 'Not stored'
              : summary.hasRefreshToken
                ? 'Renews automatically'
                : summary.tokenExpiresAt
                  ? `Reconnect by ${formatUkDate(new Date(summary.tokenExpiresAt))}`
                  : 'Stored'}
          </dd>
        </div>
      </dl>

      {canManage ? (
        <div className="mt-6 flex flex-col gap-2">
          {summary.configured ? (
            <ConnectionOAuthButton provider="linkedin" status={summary.status} hasAccessToken={summary.hasAccessToken} />
          ) : null}
          {summary.hasAccessToken ? <ConnectionDisconnectButton provider="linkedin" /> : null}
        </div>
      ) : null}
    </article>
  );
}
