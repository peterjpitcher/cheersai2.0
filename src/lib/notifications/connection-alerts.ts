/**
 * Emails the owner when a working connection has been marked as needing to be
 * reconnected. Server only; service-role client.
 *
 * It works from the notices, which are only raised where a connection that was
 * in use stopped working: the publish worker and the token renewal. A
 * connection that is only half set up has no notice, so nobody is told it broke.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { env } from '@/env';
import { sendEmail } from '@/lib/email/resend';
import { emailOnce, escapeHtml, loadRecipient, markEmailOff, NOTICE_COLUMNS, type NoticeRow } from '@/lib/notifications/email-once';
import { insertNotification } from '@/lib/notifications/insert';

export const CONNECTION_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const CATEGORY = 'connection_needs_action';

const PROVIDERS: Record<string, string> = {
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

export async function tellOwnersOfBrokenConnections(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ processed: number; emailed: number; errors: number }> {
  const { data, error } = await db
    .from('notifications')
    .select(`${NOTICE_COLUMNS}, account_id`)
    .eq('category', CATEGORY)
    .is('dismissed_at', null)
    .gt('created_at', new Date(now.getTime() - CONNECTION_LOOKBACK_MS).toISOString());
  if (error) throw new Error(`Connection notices could not be read: ${error.message}`);

  // One email for each broken connection, however many notices it has.
  const byConnection = new Map<string, ConnectionNotice[]>();
  for (const notice of (data ?? []) as ConnectionNotice[]) {
    const id = connectionOf(notice);
    if (id) byConnection.set(id, [...(byConnection.get(id) ?? []), notice]);
  }

  const summary = { processed: byConnection.size, emailed: 0, errors: 0 };
  for (const [connectionId, notices] of byConnection) {
    try {
      if (notices.some((notice) => notice.metadata?.email)) continue;
      const notice = notices[0]!;
      const { data: connection, error: connectionError } = await db
        .from('social_connections')
        .select('provider, status')
        .eq('account_id', notice.account_id)
        .eq('id', connectionId)
        .maybeSingle<{ provider: string; status: string }>();
      if (connectionError) {
        summary.errors += 1;
        continue;
      }
      // Reconnected before anyone was told: nothing to say.
      if (!connection || connection.status !== 'needs_action') continue;
      const recipient = await loadRecipient(db, notice.account_id, 'emailConnections');
      if (!recipient) {
        summary.errors += 1;
        continue;
      }
      const { email } = recipient;
      if (!email || !recipient.wantsEmail) {
        await markEmailOff(db, notice.account_id, notice);
        continue;
      }
      const result = await emailOnce(db, notice.account_id, notice, () =>
        sendEmail({ to: email, ...connectionEmail(connection.provider, recipient.displayName), required: true }),
      );
      if (result === 'sent') summary.emailed += 1;
      if (result === 'failed') summary.errors += 1;
    } catch (caught) {
      summary.errors += 1;
      console.error('[notifications] could not tell the owner about a connection', caught instanceof Error ? caught.message : caught);
    }
  }
  return summary;
}
