/**
 * Reading and retrying LinkedIn and Pinterest send jobs, for the planner.
 * Server only; service-role client, every query scoped by account_id. The
 * caller must already have checked that the signed-in person may act for the
 * brand.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  PLATFORM_SEND_COLUMNS,
  toPlatformSendJob,
  type PlatformSendJob,
  type PlatformSendJobRow,
} from '@/lib/platform-send/model';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('platform-send');

/** Ids per `in` filter, so a request URL stays short. */
const IN_CHUNK = 100;

export async function listPlatformSendJobsForContent(
  accountId: string,
  contentItemIds: string[],
  db: SupabaseClient = createServiceSupabaseClient(),
): Promise<PlatformSendJob[]> {
  const jobs: PlatformSendJob[] = [];
  for (let start = 0; start < contentItemIds.length; start += IN_CHUNK) {
    const { data, error } = await db
      .from('platform_send_jobs')
      .select(PLATFORM_SEND_COLUMNS)
      .eq('account_id', accountId)
      .in('content_item_id', contentItemIds.slice(start, start + IN_CHUNK));
    if (error) throw new Error(`Send jobs lookup failed: ${error.message}`);
    jobs.push(...((data ?? []) as PlatformSendJobRow[]).map(toPlatformSendJob));
  }
  return jobs;
}

/**
 * Queues a failed or unconfirmed post again, only because a person asked. A
 * post whose time has passed is given the present time, so it is not refused
 * as too late.
 */
export async function retryPlatformSendJob(
  accountId: string,
  jobId: string,
  { db = createServiceSupabaseClient(), now = new Date() }: { db?: SupabaseClient; now?: Date } = {},
): Promise<{ success?: boolean; error?: string }> {
  const failure = { error: 'The post could not be queued again. Please try again.' };

  const { data: job, error: jobError } = await db
    .from('platform_send_jobs')
    .select(PLATFORM_SEND_COLUMNS)
    .eq('account_id', accountId)
    .eq('id', jobId)
    .maybeSingle<PlatformSendJobRow>();
  if (jobError) return failure;
  if (!job) return { error: 'That post could not be found.' };
  if (job.state !== 'failed' && job.state !== 'uncertain') return { error: 'This post is not waiting to be retried.' };

  const { data: item, error: itemError } = await db
    .from('content_items')
    .select('id, status, scheduled_for, deleted_at')
    .eq('account_id', accountId)
    .eq('id', job.content_item_id)
    .maybeSingle<{ id: string; status: string; scheduled_for: string | null; deleted_at: string | null }>();
  if (itemError) return failure;
  if (!item || item.deleted_at) return { error: 'That post has been deleted.' };
  if (item.status !== 'failed' && item.status !== 'scheduled') return { error: 'Approve the post again before retrying it.' };

  const nowIso = now.toISOString();
  const scheduledFor =
    item.scheduled_for && Date.parse(item.scheduled_for) > now.getTime() ? item.scheduled_for : nowIso;

  // The post first: the cron removes a pending job whose post is not scheduled.
  const { error: contentError } = await db
    .from('content_items')
    .update({ status: 'scheduled', scheduled_for: scheduledFor, updated_at: nowIso })
    .eq('account_id', accountId)
    .eq('id', item.id);
  if (contentError) return failure;

  const { data: updated, error: updateError } = await db
    .from('platform_send_jobs')
    .update({
      state: 'pending',
      attempts: 0,
      scheduled_for: scheduledFor,
      next_attempt_at: null,
      claimed_at: null,
      hold_reason: null,
      last_error: null,
      error_code: null,
      updated_at: nowIso,
    })
    .eq('account_id', accountId)
    .eq('id', job.id)
    .eq('state', job.state)
    .select('id');
  if (!updateError && !updated?.length) {
    // The job changed under us, most likely another retry of the same post won.
    // Leave the post alone: undoing it here would cancel that retry.
    const { data: current, error: currentError } = await db
      .from('platform_send_jobs')
      .select('state')
      .eq('account_id', accountId)
      .eq('id', job.id)
      .maybeSingle<{ state: string }>();
    if (currentError) logger.error('could not re-read a send job', toLoggableError(currentError), { jobId: job.id });
    return current?.state === 'pending' ? { success: true } : failure;
  }
  if (updateError) {
    // Put the post back, so it does not look scheduled with nothing to send it.
    await db
      .from('content_items')
      .update({ status: item.status, scheduled_for: item.scheduled_for, updated_at: nowIso })
      .eq('account_id', accountId)
      .eq('id', item.id);
    return failure;
  }
  return { success: true };
}
