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
 * Deduplicated through admin_audit: at most one heartbeat email an hour, and one
 * email for each version mismatch.
 */
const STALE_AFTER_MS = 10 * 60 * 1000;
const ALERT_EVERY_MS = 60 * 60 * 1000;
const ALERT_ACTION = 'operator_publish_queue_stale_alert';
const VERSION_ALERT_ACTION = 'operator_publish_queue_version_alert';
/** A release deploys the app and the function separately, so a short gap is normal. */
const MISMATCH_AFTER_MS = 15 * 60 * 1000;
/** Its own row in worker_heartbeats, apart from the sender's heartbeat. */
const VERSION_ROW = 'publish-queue-version';

interface VersionState {
  running: string;
  expected: string;
  mismatchSince: string | null;
}

export type PublishQueueWatchResult = 'healthy' | 'alerted' | 'already_alerted';

async function alertedWithinTheHour(service: SupabaseClient, action: string, now: Date): Promise<boolean> {
  return alertedSince(service, action, now.getTime() - ALERT_EVERY_MS);
}

async function alertedSince(service: SupabaseClient, action: string, sinceMs: number): Promise<boolean> {
  const { data, error } = await service
    .from('admin_audit')
    .select('id')
    .eq('action', action)
    .gt('created_at', new Date(sinceMs).toISOString())
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`admin_audit lookup failed: ${error.message}`);
  return Boolean(data);
}

async function readVersionState(service: SupabaseClient): Promise<VersionState | null> {
  const { data, error } = await service
    .from('worker_heartbeats')
    .select('metadata')
    .eq('name', VERSION_ROW)
    .maybeSingle<{ metadata: VersionState | null }>();
  if (error) throw new Error(`worker_heartbeats lookup failed: ${error.message}`);
  return data?.metadata ?? null;
}

/**
 * Called by publish-scheduler with the version that answered, to remember since
 * when it has differed from the one this app expects. It runs every minute, so
 * it writes only when the answer changes.
 */
export async function recordPublishQueueVersion(
  service: SupabaseClient,
  running: string,
  expected: string,
  now: Date = new Date(),
): Promise<void> {
  const nowIso = now.toISOString();
  const held = await readVersionState(service);
  if (held && held.running === running && held.expected === expected) return;
  const mismatchSince = running === expected ? null : (held?.mismatchSince ?? nowIso);
  const { error } = await service
    .from('worker_heartbeats')
    .upsert(
      { name: VERSION_ROW, last_run_at: nowIso, updated_at: nowIso, metadata: { running, expected, mismatchSince } },
      { onConflict: 'name' },
    );
  if (error) throw new Error(`worker_heartbeats write failed: ${error.message}`);
}

/** Emails the operator once when the deployed function has been out of step for more than 15 minutes. */
export async function watchPublishQueueVersion(
  service: SupabaseClient,
  now: Date = new Date(),
): Promise<PublishQueueWatchResult> {
  const state = await readVersionState(service);
  const sinceMs = Date.parse(state?.mismatchSince ?? '');
  if (!state || !Number.isFinite(sinceMs) || now.getTime() - sinceMs <= MISMATCH_AFTER_MS) return 'healthy';
  if (await alertedSince(service, VERSION_ALERT_ACTION, sinceMs)) return 'already_alerted';

  const to = env.server.OPERATOR_ALERT_EMAIL;
  if (!to) throw new Error('OPERATOR_ALERT_EMAIL is not set; cannot send operator alert.');

  await sendEmail({
    to,
    subject: '[Cheers operator] The publish-queue function is not the version the app expects',
    html: `
<p>Since ${londonTime(sinceMs)} the publish-queue function has not matched the app. It reports ${escapeHtml(state.running)} and the app expects ${escapeHtml(state.expected)}.</p>
<p>Deploy the publish-queue function from the main branch.</p>
<p>You will not be told again about this mismatch.</p>
`.trim(),
    required: true,
  });
  await logAdminEvent({
    actorUserId: null,
    action: VERSION_ALERT_ACTION,
    detail: { running: state.running, expected: state.expected, since: state.mismatchSince },
  });
  return 'alerted';
}

function londonTime(ms: number): string {
  return DateTime.fromMillis(ms, { zone: DEFAULT_TIMEZONE })
    .setLocale('en-GB')
    .toFormat("cccc d LLLL yyyy 'at' HH:mm ZZZZ");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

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

  if (await alertedWithinTheHour(service, ALERT_ACTION, now)) return 'already_alerted';

  const to = env.server.OPERATOR_ALERT_EMAIL;
  if (!to) throw new Error('OPERATOR_ALERT_EMAIL is not set; cannot send operator alert.');

  const minutes = hasRun ? Math.floor((now.getTime() - lastRunMs) / 60_000) : null;
  const lastRun = hasRun
    ? `The last successful run was on ${londonTime(lastRunMs)}, ${minutes} minutes ago.`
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
