/**
 * Putting a publish job back in the queue. The database allows one live job
 * (queued, in progress, held or uncertain) per post and placement, so exactly
 * one job is chosen, and the write only lands while it is as it was read.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { isUnconfirmedJob, type PublishJobState } from '@/lib/content/assert-editable';

/** A job that is waiting, or stopped without sending: it may go back in the queue. */
export const REARMABLE_JOB_STATUSES: readonly string[] = ['queued', 'failed', 'held'];

/** The live waiting job if there is one, else the newest failed job, else null. */
export function jobToRearm<Job extends PublishJobState>(jobs: ReadonlyArray<Job>): Job | null {
  const usable = jobs.filter((job) => REARMABLE_JOB_STATUSES.includes(job.status) && !isUnconfirmedJob(job));
  return (
    usable.find((job) => job.status !== 'failed') ??
    [...usable].sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))[0] ??
    null
  );
}

/**
 * Writes `fields` to the job. False means it changed since it was read, so the
 * sender has it and nothing was written. Throws when the write fails.
 */
export async function rearmPublishJob(
  supabase: SupabaseClient,
  job: PublishJobState,
  fields: Record<string, unknown>,
): Promise<boolean> {
  let query = supabase.from('publish_jobs').update(fields).eq('id', job.id).eq('status', job.status);
  // A job can turn unconfirmed without changing status, so the code must match too.
  query = job.error_code ? query.eq('error_code', job.error_code) : query.is('error_code', null);
  const { data, error } = await query.select('id');
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}
