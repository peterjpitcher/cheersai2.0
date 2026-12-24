/**
 * One email per in-app notice, however often a cron runs. The notice's own
 * metadata carries the claim, so two runs that overlap cannot both send.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

/** A claim older than this belongs to a run that died, and may be taken over. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

export interface NoticeRow {
  id: string;
  category: string | null;
  metadata: Record<string, unknown> | null;
  resource_id: string | null;
  created_at: string;
  dismissed_at: string | null;
}

export const NOTICE_COLUMNS = 'id, category, metadata, resource_id, created_at, dismissed_at';

export type EmailOnceResult = 'sent' | 'already' | 'failed';

/**
 * `send` must throw when the email did not go, so the claim is given back.
 * `key` names which email: the owner's, or the operator's copy.
 */
export async function emailOnce(
  db: SupabaseClient,
  accountId: string,
  notice: NoticeRow,
  send: () => Promise<void>,
  { key = 'email', now = new Date() }: { key?: 'email' | 'operatorEmail'; now?: Date } = {},
): Promise<EmailOnceResult> {
  const metadata = notice.metadata ?? {};
  const state = metadata[key];
  const atKey = `${key}At`;
  const claimedAt = typeof metadata[atKey] === 'string' ? (metadata[atKey] as string) : null;
  const stale = state === 'sending' && claimedAt !== null && now.getTime() - Date.parse(claimedAt) > STALE_CLAIM_MS;
  if (state && !stale) return 'already';

  const claim = db
    .from('notifications')
    .update({ metadata: { ...metadata, [key]: 'sending', [atKey]: now.toISOString() } })
    .eq('id', notice.id)
    .eq('account_id', accountId);
  const guarded = stale ? claim.eq(`metadata->>${atKey}`, claimedAt) : claim.is(`metadata->>${key}`, null);
  const { data, error } = await guarded.select('id');
  if (error) return 'failed';
  if (!data?.length) return 'already';

  try {
    await send();
  } catch (sendError) {
    console.error('[notifications] could not send an owner email', sendError instanceof Error ? sendError.message : sendError);
    const { error: releaseError } = await db.from('notifications').update({ metadata }).eq('id', notice.id).eq('account_id', accountId);
    if (releaseError) console.error('[notifications] could not release an email claim', releaseError.message);
    return 'failed';
  }

  // Kept on the row in hand too, so a second email on this notice builds on it.
  notice.metadata = { ...metadata, [key]: 'sent', [atKey]: now.toISOString() };
  const { error: recordError } = await db
    .from('notifications')
    .update({ metadata: notice.metadata })
    .eq('id', notice.id)
    .eq('account_id', accountId);
  if (recordError) console.error('[notifications] could not record a sent email', recordError.message);
  return 'sent';
}

/** Records that no email is wanted, so it is not considered again. */
export async function markEmailOff(db: SupabaseClient, accountId: string, notice: NoticeRow): Promise<void> {
  if (notice.metadata?.email) return;
  const { error } = await db
    .from('notifications')
    .update({ metadata: { ...(notice.metadata ?? {}), email: 'off' } })
    .eq('id', notice.id)
    .eq('account_id', accountId);
  if (error) console.error('[notifications] could not record an email preference', error.message);
}

export interface Recipient {
  /** Null when the brand has no address. */
  email: string | null;
  displayName: string | null;
  wantsEmail: boolean;
}

/**
 * Who hears about a brand's problems: the brand's own email address, unless
 * that kind of email is switched off in Settings. Null when it cannot be read.
 */
export async function loadRecipient(
  db: SupabaseClient,
  accountId: string,
  preference: 'emailFailures' | 'emailConnections',
): Promise<Recipient | null> {
  const { data: defaults, error: defaultsError } = await db
    .from('posting_defaults')
    .select('notifications')
    .eq('account_id', accountId)
    .maybeSingle<{ notifications: Record<string, unknown> | null }>();
  if (defaultsError) return null;
  const { data: account, error: accountError } = await db
    .from('accounts')
    .select('email, display_name')
    .eq('id', accountId)
    .maybeSingle<{ email: string | null; display_name: string | null }>();
  if (accountError) return null;
  return {
    email: account?.email || null,
    displayName: account?.display_name ?? null,
    wantsEmail: defaults?.notifications?.[preference] !== false,
  };
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
