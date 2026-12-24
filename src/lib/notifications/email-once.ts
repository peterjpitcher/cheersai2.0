/**
 * One email per in-app notice, however often a cron runs. The notice's own
 * metadata carries the claim, so two runs that overlap cannot both send.
 */

import { createHash } from 'node:crypto';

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

/** One email is tried this many times, a run apart, and then given up. */
export const MAX_EMAIL_TRIES = 12;

export type EmailOnceResult = 'sent' | 'already' | 'failed';
export type ClaimResult = 'claimed' | 'already' | 'failed';
/** `email` is the owner's, `operatorEmail` the operator's copy. */
export type EmailKey = 'email' | 'operatorEmail';

/** The same for every try at the same notices, so the email service sends it once. */
export function emailIdempotencyKey(noticeIds: readonly string[], key: EmailKey = 'email'): string {
  return `notices/${createHash('sha256').update([...noticeIds].sort().join(',')).digest('hex')}/${key}`;
}

async function write(db: SupabaseClient, accountId: string, notice: NoticeRow, metadata: Record<string, unknown>): Promise<void> {
  notice.metadata = metadata;
  const { error } = await db.from('notifications').update({ metadata }).eq('id', notice.id).eq('account_id', accountId);
  if (error) console.error('[notifications] could not record the state of an email', error.message);
}

/** Takes the right to send this notice's email. Only one of two overlapping runs gets it. */
export async function claimEmail(
  db: SupabaseClient,
  accountId: string,
  notice: NoticeRow,
  { key = 'email', now = new Date() }: { key?: EmailKey; now?: Date } = {},
): Promise<ClaimResult> {
  const metadata = notice.metadata ?? {};
  const state = metadata[key];
  const atKey = `${key}At`;
  const claimedAt = typeof metadata[atKey] === 'string' ? (metadata[atKey] as string) : null;
  const stale = state === 'sending' && claimedAt !== null && now.getTime() - Date.parse(claimedAt) > STALE_CLAIM_MS;
  if (state && !stale) return 'already';

  const tries = Number(metadata[`${key}Tries`] ?? 0);
  if (tries >= MAX_EMAIL_TRIES) {
    await write(db, accountId, notice, { ...metadata, [key]: 'gave_up' });
    return 'already';
  }

  const claimed = { ...metadata, [key]: 'sending', [atKey]: now.toISOString(), [`${key}Tries`]: tries + 1 };
  const claim = db.from('notifications').update({ metadata: claimed }).eq('id', notice.id).eq('account_id', accountId);
  const guarded = stale ? claim.eq(`metadata->>${atKey}`, claimedAt) : claim.is(`metadata->>${key}`, null);
  const { data, error } = await guarded.select('id');
  if (error) return 'failed';
  if (!data?.length) return 'already';
  notice.metadata = claimed;
  return 'claimed';
}

/** Records how a claimed send went: sent, to be tried again, or given up. */
export async function settleEmail(
  db: SupabaseClient,
  accountId: string,
  notice: NoticeRow,
  sent: boolean,
  { key = 'email', now = new Date() }: { key?: EmailKey; now?: Date } = {},
): Promise<void> {
  const metadata: Record<string, unknown> = { ...(notice.metadata ?? {}) };
  if (sent) {
    metadata[key] = 'sent';
    metadata[`${key}At`] = now.toISOString();
  } else if (Number(metadata[`${key}Tries`] ?? 0) >= MAX_EMAIL_TRIES) {
    metadata[key] = 'gave_up';
    console.error(`[notifications] giving up on an email after ${MAX_EMAIL_TRIES} tries`, { accountId, noticeId: notice.id, key });
  } else {
    delete metadata[key];
    delete metadata[`${key}At`];
  }
  await write(db, accountId, notice, metadata);
}

/** `send` must throw when the email did not go. */
export async function emailOnce(
  db: SupabaseClient,
  accountId: string,
  notice: NoticeRow,
  send: (idempotencyKey: string) => Promise<void>,
  options: { key?: EmailKey; now?: Date } = {},
): Promise<EmailOnceResult> {
  const claim = await claimEmail(db, accountId, notice, options);
  if (claim !== 'claimed') return claim;
  try {
    await send(emailIdempotencyKey([notice.id], options.key));
  } catch (error) {
    console.error('[notifications] could not send an email', error instanceof Error ? error.message : error);
    await settleEmail(db, accountId, notice, false, options);
    return 'failed';
  }
  await settleEmail(db, accountId, notice, true, options);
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
