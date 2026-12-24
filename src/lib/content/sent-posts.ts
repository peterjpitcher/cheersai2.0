import type { SupabaseClient } from '@supabase/supabase-js';

import {
  SENDING_JOB_STATUSES,
  SENT_JOB_STATUSES,
  UNCONFIRMED_ERROR_CODE,
  UNCONFIRMED_LEFT_ERROR_CODE,
} from '@/lib/content/assert-editable';
import { isSchemaMissingError } from '@/lib/supabase/errors';

/** Send job states of LinkedIn and Pinterest that mean the post is or may be out. */
const SENT_SEND_STATES = ['sent', 'sending', 'uncertain'];
/** The same for a post's Google version, which is deleted with the post. */
const SENT_GOOGLE_STATES = ['sent', 'claimed', 'uncertain'];
/** Ids per `in` filter, so a request URL stays short and no answer is cut off. */
export const ID_CHUNK = 100;

/**
 * Which of these posts went out, or may have. Such a post is never deleted for
 * good. Asked by post id: a publish job made by the sender carries no
 * account_id. Throws when a lookup fails.
 */
export async function postIdsWithSentJobs(
  supabase: SupabaseClient,
  contentIds: string[],
  accountId?: string,
): Promise<Set<string>> {
  const ids = new Set<string>();

  for (let start = 0; start < contentIds.length; start += ID_CHUNK) {
    const chunk = contentIds.slice(start, start + ID_CHUNK);
    const jobs = () => supabase.from('publish_jobs').select('content_item_id').in('content_item_id', chunk);
    const sends = (table: 'platform_send_jobs' | 'gbp_posts', states: string[]) => {
      const query = supabase.from(table).select('content_item_id').in('content_item_id', chunk).in('state', states);
      return accountId ? query.eq('account_id', accountId) : query;
    };

    const results = await Promise.all([
      jobs().in('status', [...SENT_JOB_STATUSES, ...SENDING_JOB_STATUSES]),
      jobs().in('error_code', [UNCONFIRMED_ERROR_CODE, UNCONFIRMED_LEFT_ERROR_CODE]),
      sends('platform_send_jobs', SENT_SEND_STATES),
      sends('gbp_posts', SENT_GOOGLE_STATES),
    ]);
    for (const [index, { data, error }] of results.entries()) {
      // The two later tables are newer than some databases.
      if (error && !(index > 1 && isSchemaMissingError(error))) throw error;
      for (const row of (data ?? []) as Array<{ content_item_id: string }>) ids.add(row.content_item_id);
    }
  }
  return ids;
}
