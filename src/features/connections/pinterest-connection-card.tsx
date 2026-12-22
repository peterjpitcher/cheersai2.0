import type { ReactElement } from 'react';

import { ConnectionDisconnectButton } from '@/features/connections/connection-disconnect-button';
import { ConnectionOAuthButton } from '@/features/connections/connection-oauth-button';
import { getPinterestConnectionSummary } from '@/lib/connections/pinterest-data';
import { PINTEREST_CONNECT_MESSAGES } from '@/lib/connections/pinterest-messages';

const STATUS_STYLES = {
  active: 'bg-emerald-100 text-emerald-700',
  expiring: 'bg-amber-100 text-amber-700',
  needs_action: 'bg-rose-100 text-rose-700',
} as const;

/** The Pinterest card. Renders nothing for a brand without Pinterest switched on. */
export async function PinterestConnectionCard({ canManage }: { canManage: boolean }): Promise<ReactElement | null> {
  const summary = await getPinterestConnectionSummary();
  if (!summary) return null;

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <span className={`inline-block rounded-full px-3 py-1 text-xs font-semibold capitalize ${STATUS_STYLES[summary.status]}`}>
        {summary.hasAccessToken ? summary.status.replace('_', ' ') : 'Not connected'}
      </span>
      <h3 className="mt-4 text-lg font-semibold text-slate-900">Pinterest</h3>
      <p className="text-sm text-slate-600">{summary.accountName ?? 'Your Pinterest account'}</p>

      {!summary.configured ? (
        <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700">
          {PINTEREST_CONNECT_MESSAGES.notSetUp}
        </p>
      ) : null}

      <dl className="mt-4 space-y-2 text-xs text-slate-500">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <dt>Default board</dt>
          <dd className="break-words text-right">{summary.boardName ?? 'None chosen'}</dd>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <dt>Access</dt>
          <dd className="text-right">
            {!summary.hasAccessToken ? 'Not stored' : summary.status === 'active' ? 'Renews automatically' : 'Reconnect to keep posting'}
          </dd>
        </div>
      </dl>

      {canManage ? (
        <div className="mt-6 flex flex-col gap-2">
          {summary.configured ? (
            <ConnectionOAuthButton provider="pinterest" status={summary.status} hasAccessToken={summary.hasAccessToken} />
          ) : null}
          {summary.configured && summary.status === 'active' ? (
            // Signing in again is how the boards are listed; the chooser marks the current one.
            <ConnectionOAuthButton provider="pinterest" status={summary.status} hasAccessToken label="Change board" />
          ) : null}
          {summary.hasAccessToken ? <ConnectionDisconnectButton provider="pinterest" /> : null}
        </div>
      ) : null}
    </article>
  );
}
