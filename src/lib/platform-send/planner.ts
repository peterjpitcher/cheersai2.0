/**
 * What the planner may do with a post the app sends itself (LinkedIn today).
 * Such a post never gets a publish_jobs row: the platform-send cron makes its
 * job from the scheduled content item. Server only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { listPlatformSendJobsForContent } from '@/lib/platform-send/data';
import type { PlatformSendJob } from '@/lib/platform-send/model';

export const SEND_REFUSALS = {
  sent: 'This post has already been published.',
  sending: 'This post is being sent right now. Wait a minute, then check the planner.',
  uncertain: 'We could not confirm whether this post went out. Check the page, then use Retry on the post if it is not there.',
} as const;

/**
 * The post's send job, if it has one, and why the post may not be approved or
 * moved. A job that is pending or held follows the post by itself; a failed one
 * must be queued again (retryPlatformSendJob); an unconfirmed one is never
 * queued by saving a time, only by the Retry button.
 */
export async function readSendJobForSchedule(
  accountId: string,
  contentId: string,
  db: SupabaseClient,
): Promise<{ job: PlatformSendJob | null; refusal: string | null }> {
  const [job = null] = await listPlatformSendJobsForContent(accountId, [contentId], db);
  if (!job || (job.state !== 'sent' && job.state !== 'sending' && job.state !== 'uncertain')) return { job, refusal: null };
  return { job, refusal: SEND_REFUSALS[job.state] };
}
