import type { SupabaseClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';

import { env } from '@/env';
import { logAdminEvent } from '@/lib/admin/audit';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { sendEmail } from '@/lib/email/resend';

/**
 * Tells the operator when the Facebook and Instagram sender (publish-queue) has
 * not completed a successful run for a while. It must be called from a cron
 * other than publish-scheduler, or it would stop along with what it watches.
 *
 * Deduplicated through admin_audit: at most one email an hour.
 */
const STALE_AFTER_MS = 10 * 60 * 1000;
const ALERT_EVERY_MS = 60 * 60 * 1000;
const ALERT_ACTION = 'operator_publish_queue_stale_alert';

export type PublishQueueWatchResult = 'healthy' | 'alerted' | 'already_alerted';

export async function watchPublishQueueHeartbeat(
  service: SupabaseClient,
  now: Date = new Date(),
): Promise<PublishQueueWatchResult> {
  const { data: heartbeat, error: heartbeatError } = await service
    .from('worker_heartbeats')
    .select('last_run_at')
    .eq('name', 'publish-queue')
    .maybeSingle<{ last_run_at: string | null }>();
  if (heartbeatError) throw new Error(`worker_heartbeats lookup failed: ${heartbeatError.message}`);

  const lastRunMs = Date.parse(heartbeat?.last_run_at ?? '');
  const hasRun = Number.isFinite(lastRunMs);
  if (hasRun && now.getTime() - lastRunMs <= STALE_AFTER_MS) return 'healthy';

  const { data: recentAlert, error: auditError } = await service
    .from('admin_audit')
    .select('id')
    .eq('action', ALERT_ACTION)
    .gt('created_at', new Date(now.getTime() - ALERT_EVERY_MS).toISOString())
    .limit(1)
    .maybeSingle();
  if (auditError) throw new Error(`admin_audit lookup failed: ${auditError.message}`);
  if (recentAlert) return 'already_alerted';

  const to = env.server.OPERATOR_ALERT_EMAIL;
  if (!to) throw new Error('OPERATOR_ALERT_EMAIL is not set; cannot send operator alert.');

  const minutes = hasRun ? Math.floor((now.getTime() - lastRunMs) / 60_000) : null;
  const lastRun = hasRun
    ? `The last successful run was on ${DateTime.fromMillis(lastRunMs, { zone: DEFAULT_TIMEZONE })
        .setLocale('en-GB')
        .toFormat("cccc d LLLL yyyy 'at' HH:mm ZZZZ")}, ${minutes} minutes ago.`
    : 'No successful run has been recorded.';

  await sendEmail({
    to,
    subject: '[Cheers operator] Facebook and Instagram posting may have stopped',
    html: `
<p>The sender for Facebook and Instagram posts has not completed a successful run in the last 10 minutes. ${lastRun}</p>
<p>Posts due since then may not have gone out. Check the publish-scheduler cron in Vercel and the publish-queue function logs in Supabase.</p>
<p>While this carries on you will get at most one of these emails an hour.</p>
`.trim(),
    required: true,
  });

  await logAdminEvent({
    actorUserId: null,
    action: ALERT_ACTION,
    detail: { lastRunAt: heartbeat?.last_run_at ?? null },
  });
  return 'alerted';
}
