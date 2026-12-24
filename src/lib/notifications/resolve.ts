/**
 * Clears notices for problems that have since gone away, so the badge counts
 * only what still needs doing. Server only; service-role client.
 *
 * Notices stamped by the email step, bookings notices, and anything raised
 * since the release date below are touched. Older ones are left for a person.
 * A connection or bookings warning that is over is also marked `solved`, read
 * or not, so that if the problem returns it counts as news.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { DISMISSED_REASON } from '@/lib/google-posts/failed';
import { NOTICE_COLUMNS, type NoticeRow } from '@/lib/notifications/email-once';
import { readAll, readChunked } from '@/lib/supabase/paged';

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
];
const WARNING_CATEGORIES = ['connection_needs_action', 'capi_send_failed'];
/** Unstamped and on-hold notices older than this are left for a person to clear. */
const CLEAR_FROM = Date.parse('2026-12-24T00:00:00.000Z');
/** Meta takes a booking up to seven days old. */
const BOOKING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const HELD = new Set(['publish_held', 'platform_post_held']);

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

type Notice = NoticeRow & { account_id: string; read_at: string | null };
type State = { state: string; resolved: boolean; dismissed: boolean };

const COLUMNS = `${NOTICE_COLUMNS}, account_id, read_at`;

async function statesById(
  db: SupabaseClient,
  accountId: string,
  table: string,
  column: string,
  ids: string[],
): Promise<Map<string, State>> {
  const extra = table === 'publish_jobs' ? ', resolved_at' : table === 'gbp_posts' ? ', hold_reason' : '';
  const { data, error } = await readChunked<Record<string, string | null>>(ids, (chunk, from, to) => {
    const query = db.from(table).select(`id, ${column}${extra}`).in('id', chunk);
    // Older publish jobs carry no brand id: the ids still come only from this brand's notices.
    return (table === 'publish_jobs' ? query.or(`account_id.eq.${accountId},account_id.is.null`) : query.eq('account_id', accountId))
      .order('id')
      .range(from, to);
  });
  if (error) throw new Error(`Current states could not be read from ${table}: ${error.message}`);
  return new Map(
    data.map((row) => [
      row.id!,
      { state: row[column] ?? '', resolved: Boolean(row.resolved_at), dismissed: row.hold_reason === DISMISSED_REASON },
    ]),
  );
}

/** Which of one brand's notices are about something that is over. */
async function findSolved(db: SupabaseClient, accountId: string, notices: Notice[], now: Date): Promise<Notice[]> {
  const jobId = (notice: Notice) =>
    text(notice.metadata?.jobId) ?? text(notice.metadata?.job_id) ?? text(notice.metadata?.connectionId) ?? notice.resource_id;
  const ids = (match: (category: string) => boolean) => [
    ...new Set(notices.filter((n) => match(n.category ?? '')).flatMap((n) => jobId(n) ?? [])),
  ];

  const meta = await statesById(db, accountId, 'publish_jobs', 'status', ids((c) => c.includes('publish_')));
  const sends = await statesById(db, accountId, 'platform_send_jobs', 'state', ids((c) => c.startsWith('platform_')));
  const google = await statesById(db, accountId, 'gbp_posts', 'state', ids((c) => c.startsWith('google_')));
  const connections = await statesById(db, accountId, 'social_connections', 'status', ids((c) => c.startsWith('connection_')));

  // A post that has been deleted needs nothing more doing.
  const contentIds = [...new Set(notices.flatMap((n) => text(n.metadata?.contentId) ?? []))];
  const posts = await readChunked<{ id: string; deleted_at: string | null }>(contentIds, (chunk, from, to) =>
    db.from('content_items').select('id, deleted_at').eq('account_id', accountId).in('id', chunk).order('id').range(from, to),
  );
  if (posts.error) throw new Error(`Posts could not be read: ${posts.error.message}`);
  const deleted = new Set(posts.data.filter((row) => row.deleted_at).map((row) => row.id));

  // Bookings: cleared once none from the window is still refused.
  let refusing = false;
  if (notices.some((n) => n.category === 'capi_send_failed')) {
    const bookings = await db
      .from('booking_conversion_events')
      .select('booking_id')
      .eq('account_id', accountId)
      .eq('capi_status', 'failed')
      .gte('occurred_at', new Date(now.getTime() - BOOKING_WINDOW_MS).toISOString())
      .limit(1);
    if (bookings.error) throw new Error(`Bookings could not be read: ${bookings.error.message}`);
    refusing = Boolean(bookings.data?.length);
  }

  return notices.filter((notice) => {
    const category = notice.category ?? '';
    if (category === 'capi_send_failed') return !refusing;
    const contentId = text(notice.metadata?.contentId);
    if (contentId && deleted.has(contentId)) return true;
    const id = jobId(notice);
    if (!id) return false;
    if (category.startsWith('connection_')) return connections.get(id)?.state === 'active';
    const job = (category.startsWith('google_') ? google : category.startsWith('platform_') ? sends : meta).get(id);
    if (!job) return false;
    if (job.resolved || job.dismissed) return true;
    if (HELD.has(category)) return job.state !== 'held';
    if (category === 'google_post_rejected') return false;
    return ['succeeded', 'sent', 'queued', 'pending', 'in_progress', 'sending'].includes(job.state);
  });
}

function mayClear(notice: Notice): boolean {
  if (notice.category === 'capi_send_failed') return true;
  const recent = Date.parse(notice.created_at) >= CLEAR_FROM;
  return HELD.has(notice.category ?? '') ? recent : recent || Boolean(notice.metadata?.email);
}

async function update(db: SupabaseClient, notice: Notice, changes: Record<string, unknown>): Promise<void> {
  const { error } = await db.from('notifications').update(changes).eq('id', notice.id).eq('account_id', notice.account_id);
  if (error) throw new Error(`A notice could not be cleared: ${error.message}`);
}

export async function clearResolvedNotices(db: SupabaseClient, now: Date = new Date()): Promise<{ cleared: number }> {
  const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
  // Read everything before changing anything: the changes move rows out of these reads.
  const open = await readAll<Notice>((from, to) =>
    db
      .from('notifications')
      .select(COLUMNS)
      .in('category', CATEGORIES)
      .is('read_at', null)
      .is('dismissed_at', null)
      .gt('created_at', since)
      .order('id')
      .range(from, to),
  );
  if (open.error) throw new Error(`Notices could not be read: ${open.error.message}`);
  const warnings = await readAll<Notice>((from, to) =>
    db.from('notifications').select(COLUMNS).in('category', WARNING_CATEGORIES).is('metadata->>solved', null).order('id').range(from, to),
  );
  if (warnings.error) throw new Error(`Warnings could not be read: ${warnings.error.message}`);

  const byAccount = new Map<string, Notice[]>();
  for (const notice of [...open.data.filter(mayClear), ...warnings.data]) {
    byAccount.set(notice.account_id, [...(byAccount.get(notice.account_id) ?? []), notice]);
  }

  let cleared = 0;
  const nowIso = now.toISOString();
  for (const [accountId, notices] of byAccount) {
    for (const notice of await findSolved(db, accountId, notices, now)) {
      const warning = WARNING_CATEGORIES.includes(notice.category ?? '');
      const clear = !notice.read_at && mayClear(notice);
      await update(db, notice, {
        ...(warning ? { metadata: { ...(notice.metadata ?? {}), solved: true } } : {}),
        ...(clear ? { read_at: nowIso, ...(notice.category === 'connection_needs_action' ? { dismissed_at: nowIso } : {}) } : {}),
      });
      if (clear) cleared += 1;
    }
  }
  return { cleared };
}

/** Results are being read again for this connection, so its warning is over. */
export async function clearPostResultsNotices(db: SupabaseClient, accountId: string, connectionId: string, now: Date = new Date()): Promise<void> {
  const { data, error } = await db
    .from('notifications')
    .select(COLUMNS)
    .eq('account_id', accountId)
    .eq('category', 'post_results_stopped')
    .eq('resource_id', connectionId)
    .is('metadata->>solved', null);
  if (error) throw new Error(`Notices could not be read: ${error.message}`);
  for (const notice of (data ?? []) as unknown as Notice[]) {
    await update(db, notice, {
      read_at: notice.read_at ?? now.toISOString(),
      metadata: { ...(notice.metadata ?? {}), solved: true },
    });
  }
}
