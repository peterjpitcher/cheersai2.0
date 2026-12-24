/**
 * The one rule for changing a post: not sent, not being sent, not deleted.
 * Every caption, media, banner and schedule write asks here first and then
 * writes conditionally (claimForEdit), so the sender cannot slip in between.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { UNCONFIRMED_ERROR_CODE, UNCONFIRMED_LEFT_ERROR_CODE } from '../../../supabase/functions/_shared/publish-unconfirmed';

/** Content statuses a post may be changed in. */
export const EDITABLE_CONTENT_STATUSES: readonly string[] = ['draft', 'scheduled', 'queued', 'failed'];

/** Publish job statuses that mean the post is being sent, or may already exist. */
export const SENDING_JOB_STATUSES: readonly string[] = ['in_progress', 'publishing', 'uncertain'];
export const SENT_JOB_STATUSES: readonly string[] = ['succeeded', 'published', 'posted'];
/** Jobs that have sent nothing, so may be removed or put back in the queue. */
export const UNSENT_JOB_STATUSES: readonly string[] = ['queued', 'scheduled', 'pending', 'failed', 'held'];

export { UNCONFIRMED_ERROR_CODE, UNCONFIRMED_LEFT_ERROR_CODE };

export interface PublishJobState {
  id: string;
  status: string;
  error_code?: string | null;
  last_error?: string | null;
  created_at?: string | null;
}

type JobOutcome = { status: string; error_code?: string | null; last_error?: string | null };

/** Waiting for the owner to say whether the post went out. */
export function isUnconfirmedJob(job: JobOutcome): boolean {
  if (job.status === 'uncertain') return true;
  return (
    job.status === 'failed' &&
    (job.error_code === UNCONFIRMED_ERROR_CODE || job.last_error === UNCONFIRMED_ERROR_CODE)
  );
}

/**
 * The owner was asked whether it went out and chose to leave it. It may be out,
 * so it is only ever sent again after they have been asked once more.
 */
export function isLeftUnconfirmedJob(job: { error_code?: string | null }): boolean {
  return job.error_code === UNCONFIRMED_LEFT_ERROR_CODE;
}

/** Why a job under way or unanswered stops any change, or null. */
export function sendingRefusal(jobs: ReadonlyArray<JobOutcome>): string | null {
  if (jobs.some(isUnconfirmedJob)) return EDIT_REFUSALS.unconfirmed;
  return jobs.some((job) => SENDING_JOB_STATUSES.includes(job.status)) ? EDIT_REFUSALS.sending : null;
}

export const EDIT_REFUSALS = {
  unconfirmed: 'We could not confirm whether this post went out. Open it and answer the question first.',
  deleted: 'This post has been deleted. Restore it before changing it.',
  sent: 'This post has already been published, so it can no longer be changed.',
  sending: 'This post is being sent right now. Wait a minute, then check the planner.',
  changed: 'This post has just changed. Refresh the page and try again.',
  startedWhileSaving:
    'This post started sending while you were saving, so your change may not be in it. Check the post before doing anything else.',
} as const;

export interface EditablePost {
  status: string;
  deleted_at?: string | null;
  jobs?: ReadonlyArray<JobOutcome>;
}

/** Why the post may not be changed, or null when it may. */
export function assertEditable(post: EditablePost): string | null {
  if (post.deleted_at) return EDIT_REFUSALS.deleted;
  const jobs = post.jobs ?? [];
  const underWay = sendingRefusal(jobs);
  if (underWay) return underWay;
  if (post.status === 'publishing') return EDIT_REFUSALS.sending;
  if (post.status === 'posted' || post.status === 'published' || jobs.some((job) => SENT_JOB_STATUSES.includes(job.status))) {
    return EDIT_REFUSALS.sent;
  }
  return EDITABLE_CONTENT_STATUSES.includes(post.status) ? null : EDIT_REFUSALS.changed;
}

/**
 * The post's publish jobs. Asked by post id alone, after the post has been read
 * for its account: a job the sender creates itself carries no account_id, and
 * filtering on it would hide the job that matters. Throws when the read fails.
 */
export async function readPublishJobs(
  supabase: SupabaseClient,
  contentId: string,
): Promise<PublishJobState[]> {
  const { data, error } = await supabase
    .from('publish_jobs')
    .select('id, status, error_code, last_error, created_at')
    .eq('content_item_id', contentId)
    .returns<PublishJobState[]>();
  if (error) throw error;
  return data ?? [];
}

/**
 * Stamps the post only if it is still changeable. False means it moved on since
 * it was read and nothing may be written. Throws when the write fails.
 */
export async function claimForEdit(
  supabase: SupabaseClient,
  accountId: string,
  contentId: string,
  values: Record<string, unknown> = {},
): Promise<boolean> {
  const { data, error } = await supabase
    .from('content_items')
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq('id', contentId)
    .eq('account_id', accountId)
    .in('status', [...EDITABLE_CONTENT_STATUSES])
    .is('deleted_at', null)
    .select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}
