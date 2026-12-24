/**
 * Clearing up after a batch that failed part way. The sender makes and claims
 * jobs on its own, so a post it has taken or sent must be kept.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { UNCONFIRMED_ERROR_CODE } from '../../../supabase/functions/_shared/publish-unconfirmed';

const NOT_CLAIMED = ['queued', 'held', 'scheduled'];
const CLAIMED_OR_SENT = new Set(['in_progress', 'succeeded', 'uncertain']);

export interface DiscardResult {
  /** Posts that are safe to delete; their jobs are gone. */
  discard: string[];
  /** Posts the sender has taken or sent. Leave them and their jobs alone. */
  kept: string[];
}

export async function discardUnsentJobs(
  db: SupabaseClient,
  accountId: string,
  contentItemIds: string[],
): Promise<DiscardResult> {
  // Conditional on the status, so a job claimed a moment ago is not touched.
  const { error: deleteError } = await db
    .from('publish_jobs')
    .delete()
    .eq('account_id', accountId)
    .in('content_item_id', contentItemIds)
    .in('status', NOT_CLAIMED);
  if (deleteError) throw new Error(deleteError.message);

  // By post alone, so a job with no brand id still counts as taken.
  const { data, error } = await db
    .from('publish_jobs')
    .select('content_item_id, status, error_code')
    .in('content_item_id', contentItemIds);
  if (error) throw new Error(error.message);

  const taken = new Set(
    ((data ?? []) as Array<{ content_item_id: string; status: string; error_code: string | null }>)
      .filter((job) => CLAIMED_OR_SENT.has(job.status) || job.error_code === UNCONFIRMED_ERROR_CODE)
      .map((job) => job.content_item_id),
  );
  const discard = contentItemIds.filter((id) => !taken.has(id));

  if (discard.length) {
    const { error: failedError } = await db
      .from('publish_jobs')
      .delete()
      .eq('account_id', accountId)
      .in('content_item_id', discard)
      .eq('status', 'failed');
    if (failedError) throw new Error(failedError.message);
  }

  return { discard, kept: contentItemIds.filter((id) => taken.has(id)) };
}
