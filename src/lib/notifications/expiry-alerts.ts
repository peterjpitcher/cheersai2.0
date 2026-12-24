/**
 * "About to run out" emails for connections and Meta Ads. The daily check raises
 * the in-app notices; this works out which of them the owner should be emailed
 * about, and `tell-owners` sends one email per brand. One email for each date a
 * sign-in runs out, however many notices or runs there are. Service-role client.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { env } from '@/env';
import { escapeHtml, NOTICE_COLUMNS, type NoticeRow } from '@/lib/notifications/email-once';
import { readAll } from '@/lib/supabase/paged';
import { formatUkDate } from '@/lib/utils/date';

export const EXPIRING_CATEGORY = 'connection_expiring';
/** `resource_type` of a Meta Ads notice; a social connection's is 'connection'. */
export const AD_ACCOUNT_RESOURCE = 'ad_account';
/** Email only when the sign-in runs out this soon. The notice appears earlier. */
export const EMAIL_THRESHOLD_DAYS = 4;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_MS = 48 * 60 * 60 * 1000;
/** Renewals can move a date by a little; this far apart it is a new sign-in. */
const SAME_EXPIRY_MS = 7 * DAY_MS;

export interface ExpiringSignIn {
  label: string;
  ads: boolean;
  days: number;
  expiresAt: string;
}

export interface PendingExpiry {
  accountId: string;
  notice: NoticeRow;
  expiry: ExpiringSignIn;
}

const LABELS: Record<string, string> = {
  facebook: 'Facebook Page',
  instagram: 'Instagram account',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
};

export function expiringLine({ label, ads, days, expiresAt }: ExpiringSignIn): string {
  const when = `in ${days} ${days === 1 ? 'day' : 'days'} (${formatUkDate(new Date(expiresAt))})`;
  const then = ads ? 'your campaigns stop being managed' : 'posts to it will fail';
  return `Your <strong>${label}</strong> connection runs out ${when}. Reconnect it before then, or ${then}.`;
}

export function expiryEmail(expiry: ExpiringSignIn, displayName: string | null): { subject: string; html: string } {
  const link = `${env.client.NEXT_PUBLIC_SITE_URL}/connections`;
  const greeting = displayName ? `Hi ${displayName},` : 'Hi,';
  return {
    subject: `Reconnect your ${expiry.label} within ${expiry.days} ${expiry.days === 1 ? 'day' : 'days'}`,
    html: `<p>${escapeHtml(greeting)}</p>
<p>${expiringLine(expiry)}</p>
<p><a href="${link}">Reconnect on the Connections page</a></p>
<p>Cheers by Orange Jelly</p>`,
  };
}

type ExpiryNotice = NoticeRow & { account_id: string; resource_type: string | null };

/**
 * When the notice's sign-in runs out now. Null when there is nothing to warn
 * about: it is gone, already needs reconnecting, or holds no token.
 */
async function currentExpiry(
  db: SupabaseClient,
  notice: ExpiryNotice,
  now: number,
): Promise<{ label: string; ads: boolean; expiresAt: string | null } | { error: true } | null> {
  if (notice.resource_type === AD_ACCOUNT_RESOURCE) {
    const { data, error } = await db
      .from('meta_ad_accounts')
      .select('token_expires_at')
      .eq('account_id', notice.account_id)
      .eq('id', notice.resource_id)
      .maybeSingle<{ token_expires_at: string | null }>();
    if (error) return { error: true };
    if (!data) return null;
    const { data: token, error: tokenError } = await db
      .from('meta_ad_account_tokens')
      .select('token_type')
      .eq('account_id', notice.account_id)
      .eq('token_type', 'access')
      .maybeSingle();
    if (tokenError) return { error: true };
    return token ? { label: 'Meta Ads', ads: true, expiresAt: data.token_expires_at } : null;
  }

  const { data, error } = await db
    .from('social_connections')
    .select('provider, status, token_expires_at, expires_at, metadata')
    .eq('account_id', notice.account_id)
    .eq('id', notice.resource_id)
    .maybeSingle<{
      provider: string;
      status: string;
      token_expires_at: string | null;
      expires_at: string | null;
      metadata: Record<string, unknown> | null;
    }>();
  if (error) return { error: true };
  if (!data || data.status === 'needs_action') return null;
  const { data: token, error: tokenError } = await db
    .from('token_vault')
    .select('token_type')
    .eq('social_connection_id', notice.resource_id)
    .eq('token_type', 'access')
    .maybeSingle();
  if (tokenError) return { error: true };
  if (!token) return null;
  // LinkedIn and Pinterest renew themselves until the refresh token runs out.
  const refresh = data.metadata?.refreshTokenExpiresAt;
  const refreshLeft = typeof refresh === 'string' ? Date.parse(refresh) - now : Number.NaN;
  const refreshNear = refreshLeft > 0 && refreshLeft < 7 * DAY_MS;
  return {
    label: LABELS[data.provider] ?? data.provider,
    ads: false,
    expiresAt: refreshNear ? (refresh as string) : (data.token_expires_at ?? data.expires_at),
  };
}

export async function loadPendingExpiries(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ pending: PendingExpiry[]; errors: number }> {
  const recent = await readAll<ExpiryNotice>((from, to) =>
    db
      .from('notifications')
      .select(`${NOTICE_COLUMNS}, account_id, resource_type`)
      .eq('category', EXPIRING_CATEGORY)
      .is('dismissed_at', null)
      .gt('created_at', new Date(now.getTime() - LOOKBACK_MS).toISOString())
      .order('id')
      .range(from, to),
  );
  if (recent.error) throw new Error(`Expiry notices could not be read: ${recent.error.message}`);

  const newest = new Map<string, ExpiryNotice>();
  for (const notice of recent.data) {
    if (!notice.resource_id) continue;
    const seen = newest.get(notice.resource_id);
    if (!seen || Date.parse(notice.created_at) > Date.parse(seen.created_at)) newest.set(notice.resource_id, notice);
  }

  const result = { pending: [] as PendingExpiry[], errors: 0 };
  for (const [resourceId, notice] of newest) {
    const found = await currentExpiry(db, notice, now.getTime());
    if (found && 'error' in found) {
      result.errors += 1;
      continue;
    }
    if (!found?.expiresAt) continue;
    const expires = Date.parse(found.expiresAt);
    const days = Math.ceil((expires - now.getTime()) / DAY_MS);
    if (!(expires > now.getTime()) || days > EMAIL_THRESHOLD_DAYS) continue;

    // Dismissed and older notices count too: the owner has had that email.
    const { data: history, error } = await db
      .from('notifications')
      .select('metadata')
      .eq('account_id', notice.account_id)
      .eq('category', EXPIRING_CATEGORY)
      .eq('resource_id', resourceId);
    if (error) {
      result.errors += 1;
      continue;
    }
    const told = ((history ?? []) as Array<{ metadata: Record<string, unknown> | null }>).some(
      ({ metadata }) =>
        Boolean(metadata?.email) &&
        metadata?.email !== 'sending' &&
        Math.abs(Date.parse(String(metadata?.emailedFor)) - expires) < SAME_EXPIRY_MS,
    );
    if (told) continue;

    // An open notice is reused for the next sign-in, so clear the last one's email.
    const metadata: Record<string, unknown> = { ...(notice.metadata ?? {}), emailedFor: found.expiresAt };
    if (metadata.email && metadata.email !== 'sending') {
      delete metadata.email;
      delete metadata.emailAt;
      delete metadata.emailTries;
      const { error: clearError } = await db
        .from('notifications')
        .update({ metadata })
        .eq('id', notice.id)
        .eq('account_id', notice.account_id);
      if (clearError) {
        result.errors += 1;
        continue;
      }
    }
    notice.metadata = metadata;
    result.pending.push({
      accountId: notice.account_id,
      notice,
      expiry: { label: found.label, ads: found.ads, days, expiresAt: found.expiresAt },
    });
  }
  return result;
}
