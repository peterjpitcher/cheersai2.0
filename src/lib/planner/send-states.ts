/**
 * Which posts on the calendar are held, or were sent without an answer. The
 * post's own status does not say either, so the jobs are read for the posts
 * that could be in one of those states. Throws when a read fails.
 */

import { listPlatformSendJobsForContent } from '@/lib/platform-send/data';
import { isSendPlatform } from '@/lib/platform-send/model';
import { holdFor, type SendHoldState } from '@/lib/planner/status';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import type { ContentItem } from '@/types/content';

import { UNCONFIRMED_ERROR_CODE } from '../../../supabase/functions/_shared/publish-unconfirmed';

const WAITING = new Set(['scheduled', 'queued', 'approved', 'publishing']);
/** Keeps the address of an `in` filter short enough for the API. */
const CHUNK = 100;

export async function loadSendHolds(accountId: string, items: ContentItem[]): Promise<Map<string, SendHoldState>> {
  const holds = new Map<string, SendHoldState>();
  const itemById = new Map(items.map((item) => [item.id, item]));
  const note = (id: string, held: boolean, unconfirmed: boolean) => {
    const item = itemById.get(id);
    const hold = holdFor(item?.status ?? '', held, unconfirmed, isSendPlatform(item?.platform));
    if (hold) holds.set(id, hold);
  };
  const waiting = items.filter((item) => WAITING.has(item.status));
  if (!waiting.length) return holds;

  const service = createServiceSupabaseClient();
  const appSent = waiting.filter((item) => isSendPlatform(item.platform)).map((item) => item.id);
  const meta = waiting.filter((item) => !isSendPlatform(item.platform)).map((item) => item.id);

  for (let start = 0; start < meta.length; start += CHUNK) {
    const { data, error } = await service
      .from('publish_jobs')
      .select('content_item_id, status, error_code')
      .eq('account_id', accountId)
      .in('content_item_id', meta.slice(start, start + CHUNK))
      .in('status', ['held', 'uncertain', 'failed']);
    if (error) throw new Error(`Send states could not be read: ${error.message}`);
    for (const job of (data ?? []) as Array<{ content_item_id: string; status: string; error_code: string | null }>) {
      note(job.content_item_id, job.status === 'held', job.status !== 'held' && job.error_code === UNCONFIRMED_ERROR_CODE);
    }
  }

  if (appSent.length) {
    for (const job of await listPlatformSendJobsForContent(accountId, appSent, service)) {
      note(job.contentItemId, job.state === 'held', job.state === 'uncertain');
    }
  }

  return holds;
}
