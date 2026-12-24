/**
 * Clears notices for problems that have since gone away, so the badge counts
 * only what still needs doing. Server only; service-role client.
 *
 * Only notices stamped by the email step (and so new), bookings notices, and
 * "on hold" notices raised since this was introduced are touched.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { NOTICE_COLUMNS, type NoticeRow } from '@/lib/notifications/email-once';

const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const CATEGORIES = [
  'publish_failed',
  'story_publish_failed',
  'publish_unconfirmed',
  'platform_post_failed',
  'platform_post_unconfirmed',
  'platform_reconnect_needed',
  'platform_post_held',
  'publish_held',
  'google_post_failed',
  'google_post_rejected',
  'google_post_unconfirmed',
  'google_reconnect_needed',
  'connection_needs_action',
  'capi_send_failed',
];
/** On-hold notices older than this are left for a person to clear. */
const CLEAR_HELD_FROM = Date.parse('2026-12-24T00:00:00.000Z');
/** Meta takes a booking up to seven days old. */
const BOOKING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const HELD = new Set(['publish_held', 'platform_post_held']);

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

type Notice = NoticeRow & { account_id: string };
type State = { state: string; resolved: boolean };

async function statesById(
  db: SupabaseClient,
  table: string,
  column: string,
  ids: string[],
  accountIds: string[],
): Promise<Map<string, State>> {
  if (!ids.length) return new Map();
  const extra = table === 'publish_jobs' ? ', resolved_at' : '';
  const query = db.from(table).select(`id, ${column}${extra}`).in('id', ids);
  // Older publish jobs carry no brand id: the ids still come only from these brands' notices.
  const { data, error } = await (table === 'publish_jobs'
    ? query.or(`account_id.in.(${accountIds.join(',')}),account_id.is.null`)
    : query.in('account_id', accountIds));
  if (error) throw new Error(`Current states could not be read from ${table}: ${error.message}`);
  return new Map(
    ((data ?? []) as unknown as Array<Record<string, string | null>>).map((row) => [
      row.id!,
      { state: row[column] ?? '', resolved: Boolean(row.resolved_at) },
    ]),
  );
}

export async function clearResolvedNotices(db: SupabaseClient, now: Date = new Date()): Promise<{ cleared: number }> {
  const { data, error } = await db
    .from('notifications')
    .select(`${NOTICE_COLUMNS}, account_id`)
    .in('category', CATEGORIES)
    .is('read_at', null)
    .is('dismissed_at', null)
    .gt('created_at', new Date(now.getTime() - LOOKBACK_MS).toISOString());
  if (error) throw new Error(`Notices could not be read: ${error.message}`);

  const notices = ((data ?? []) as Notice[]).filter((notice) => {
    if (notice.category === 'capi_send_failed') return true;
    if (HELD.has(notice.category ?? '')) return Date.parse(notice.created_at) >= CLEAR_HELD_FROM;
    return Boolean(notice.metadata?.email);
  });
  if (!notices.length) return { cleared: 0 };

  const accountIds = [...new Set(notices.map((notice) => notice.account_id))];
  const jobId = (notice: Notice) =>
    text(notice.metadata?.jobId) ?? text(notice.metadata?.job_id) ?? text(notice.metadata?.connectionId) ?? notice.resource_id;
  const ids = (match: (category: string) => boolean) => [
    ...new Set(notices.filter((n) => match(n.category ?? '')).flatMap((n) => jobId(n) ?? [])),
  ];

  const meta = await statesById(db, 'publish_jobs', 'status', ids((c) => c.includes('publish_')), accountIds);
  const sends = await statesById(db, 'platform_send_jobs', 'state', ids((c) => c.startsWith('platform_')), accountIds);
  const google = await statesById(db, 'gbp_posts', 'state', ids((c) => c.startsWith('google_')), accountIds);
  const connections = await statesById(db, 'social_connections', 'status', ids((c) => c.startsWith('connection_')), accountIds);

  // A post that has been deleted needs nothing more doing.
  const contentIds = [...new Set(notices.flatMap((n) => text(n.metadata?.contentId) ?? []))];
  let deleted = new Set<string>();
  if (contentIds.length) {
    const posts = await db.from('content_items').select('id, deleted_at').in('account_id', accountIds).in('id', contentIds);
    if (posts.error) throw new Error(`Posts could not be read: ${posts.error.message}`);
    deleted = new Set(
      ((posts.data ?? []) as Array<{ id: string; deleted_at: string | null }>).filter((row) => row.deleted_at).map((row) => row.id),
    );
  }

  // Bookings: cleared once none from the window is still refused.
  const refusing = new Set<string>();
  for (const accountId of new Set(notices.filter((n) => n.category === 'capi_send_failed').map((n) => n.account_id))) {
    const bookings = await db
      .from('booking_conversion_events')
      .select('booking_id')
      .eq('account_id', accountId)
      .eq('capi_status', 'failed')
      .gte('occurred_at', new Date(now.getTime() - BOOKING_WINDOW_MS).toISOString())
      .limit(1);
    if (bookings.error) throw new Error(`Bookings could not be read: ${bookings.error.message}`);
    if (bookings.data?.length) refusing.add(accountId);
  }

  const resolved = notices.filter((notice) => {
    const category = notice.category ?? '';
    if (category === 'capi_send_failed') return !refusing.has(notice.account_id);
    const contentId = text(notice.metadata?.contentId);
    if (contentId && deleted.has(contentId)) return true;
    const id = jobId(notice);
    if (!id) return false;
    if (category.startsWith('connection_')) return connections.get(id)?.state === 'active';
    const job = (category.startsWith('google_') ? google : category.startsWith('platform_') ? sends : meta).get(id);
    if (!job) return false;
    if (job.resolved) return true;
    if (HELD.has(category)) return job.state !== 'held';
    if (category === 'google_post_rejected') return false;
    return ['succeeded', 'sent', 'queued', 'pending', 'in_progress', 'sending'].includes(job.state);
  });

  for (const notice of resolved) {
    const nowIso = now.toISOString();
    const { error: updateError } = await db
      .from('notifications')
      .update({ read_at: nowIso, ...(notice.category === 'connection_needs_action' ? { dismissed_at: nowIso } : {}) })
      .eq('id', notice.id)
      .eq('account_id', notice.account_id);
    if (updateError) throw new Error(`A notice could not be cleared: ${updateError.message}`);
  }
  return { cleared: resolved.length };
}
