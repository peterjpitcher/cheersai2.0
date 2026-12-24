/**
 * Emails the owner when a working connection has been marked as needing to be
 * reconnected. Server only; service-role client.
 *
 * It works from the notices, raised where a connection that was in use stopped
 * working: by the publish worker, the token renewal, and the check below for
 * any that were missed. `tell-owners` sends the email.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { env } from '@/env';
import { type ConnectionProvider, evaluateConnectionMetadata } from '@/lib/connections/metadata';
import { escapeHtml, NOTICE_COLUMNS, type NoticeRow } from '@/lib/notifications/email-once';
import { insertNotification } from '@/lib/notifications/insert';
import { readAll, readChunked } from '@/lib/supabase/paged';

export const CONNECTION_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const CATEGORY = 'connection_needs_action';

export const PROVIDERS: Record<string, string> = {
  facebook: 'Facebook Page',
  instagram: 'Instagram account',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
  gbp: 'Google',
};

export function connectionEmail(provider: string | null, displayName: string | null): { subject: string; html: string } {
  const label = PROVIDERS[provider ?? ''] ?? 'social account';
  const link = `${env.client.NEXT_PUBLIC_SITE_URL}/connections`;
  const greeting = displayName ? `Hi ${displayName},` : 'Hi,';
  return {
    subject: `Reconnect your ${label}: posts cannot go out`,
    html: `<p>${escapeHtml(greeting)}</p>
<p>Cheers can no longer use your <strong>${label}</strong> connection, so posts to it will fail until it is reconnected.</p>
<p><a href="${link}">Reconnect on the Connections page</a></p>
<p>Cheers by Orange Jelly</p>`,
  };
}

/** The one notice for a broken connection; an open one is brought up to date. */
export async function raiseConnectionNotice(
  db: SupabaseClient,
  { accountId, connectionId, provider }: { accountId: string; connectionId: string; provider: string },
): Promise<boolean> {
  const result = await insertNotification({
    supabase: db,
    accountId,
    category: CATEGORY,
    title: `${PROVIDERS[provider] ?? provider} needs to be reconnected`,
    body: 'Posts to it will fail until it is reconnected.',
    resourceType: 'connection',
    resourceId: connectionId,
  });
  if (result.status === 'failed') console.error('[notifications] could not store a connection notice', result.error);
  return result.status !== 'failed';
}

type ConnectionNotice = NoticeRow & { account_id: string };

const connectionOf = (notice: NoticeRow): string | null =>
  typeof notice.metadata?.connectionId === 'string' ? notice.metadata.connectionId : notice.resource_id;

type NeedsAction = { id: string; account_id: string; provider: string; metadata: Record<string, unknown> | null; access_token: string | null };

/**
 * A safety net for a connection that broke without a notice. Only one that was
 * set up and still holds a token counts: disconnecting removes the tokens, and
 * a half finished set up lacks its page or location. Any notice not marked as
 * solved, dismissed ones included, means the owner has had theirs.
 */
export async function raiseMissingConnectionNotices(db: SupabaseClient): Promise<{ errors: number }> {
  const connections = await readAll<NeedsAction>((from, to) =>
    db
      .from('social_connections')
      .select('id, account_id, provider, metadata, access_token')
      .eq('status', 'needs_action')
      .order('id')
      .range(from, to),
  );
  if (connections.error) throw new Error(`Connections could not be read: ${connections.error.message}`);
  const setUp = connections.data.filter((row) => evaluateConnectionMetadata(row.provider as ConnectionProvider, row.metadata).complete);

  const vault = await readChunked<{ social_connection_id: string }>(
    setUp.map((row) => row.id),
    (chunk, from, to) =>
      db.from('token_vault').select('social_connection_id').in('social_connection_id', chunk).order('social_connection_id').range(from, to),
  );
  if (vault.error) throw new Error(`Connection tokens could not be read: ${vault.error.message}`);
  const stored = new Set(vault.data.map((row) => row.social_connection_id));
  const broken = setUp.filter((row) => row.access_token || stored.has(row.id));

  const notices = await readChunked<ConnectionNotice>(
    [...new Set(broken.map((row) => row.account_id))],
    (chunk, from, to) =>
      db
        .from('notifications')
        .select(`${NOTICE_COLUMNS}, account_id`)
        .eq('category', CATEGORY)
        .in('account_id', chunk)
        .order('id')
        .range(from, to),
  );
  if (notices.error) throw new Error(`Connection notices could not be read: ${notices.error.message}`);
  const told = new Set(notices.data.filter((notice) => !notice.metadata?.solved).map(connectionOf));

  let errors = 0;
  for (const row of broken) {
    if (told.has(row.id)) continue;
    const raised = await raiseConnectionNotice(db, { accountId: row.account_id, connectionId: row.id, provider: row.provider });
    if (!raised) errors += 1;
  }
  return { errors };
}

export interface PendingConnection {
  accountId: string;
  provider: string;
  notice: NoticeRow;
}

/** The broken connections whose owners have not yet had the email, one each. */
export async function loadPendingConnections(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ processed: number; pending: PendingConnection[]; errors: number }> {
  const { data, error } = await readAll<ConnectionNotice>((from, to) =>
    db
      .from('notifications')
      .select(`${NOTICE_COLUMNS}, account_id`)
      .eq('category', CATEGORY)
      .is('dismissed_at', null)
      .gt('created_at', new Date(now.getTime() - CONNECTION_LOOKBACK_MS).toISOString())
      .order('id')
      .range(from, to),
  );
  if (error) throw new Error(`Connection notices could not be read: ${error.message}`);

  // One email for each broken connection, however many notices it has.
  const byConnection = new Map<string, ConnectionNotice[]>();
  for (const notice of data) {
    const id = connectionOf(notice);
    if (id && !notice.metadata?.solved) byConnection.set(id, [...(byConnection.get(id) ?? []), notice]);
  }

  const result = { processed: byConnection.size, pending: [] as PendingConnection[], errors: 0 };
  for (const [connectionId, notices] of byConnection) {
    if (notices.some((notice) => notice.metadata?.email && notice.metadata.email !== 'sending')) continue;
    const notice = notices[0]!;
    const { data: connection, error: connectionError } = await db
      .from('social_connections')
      .select('provider, status')
      .eq('account_id', notice.account_id)
      .eq('id', connectionId)
      .maybeSingle<{ provider: string; status: string }>();
    if (connectionError) {
      result.errors += 1;
      continue;
    }
    // Reconnected before anyone was told: nothing to say.
    if (connection?.status === 'needs_action') result.pending.push({ accountId: notice.account_id, provider: connection.provider, notice });
  }
  return result;
}
