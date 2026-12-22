/**
 * The create phase: a send job for every scheduled LinkedIn or Pinterest post
 * that has none yet, for the platforms a brand has switched on and connected.
 * Server only; service-role client scoped by account_id.
 *
 * The sender makes its own jobs from scheduled content, as the publish worker
 * and the Google cron do, so the scheduling code needs no enqueue step. The
 * unique content_item_id is what guarantees one job per post.
 */

import type { PlatformSendBrand } from '@/lib/platform-send/brands';
import type { PlatformSendDeps } from '@/lib/platform-send/deps';
import { isSendPlatform } from '@/lib/platform-send/model';

/** Scheduled posts read per brand per run, earliest first. */
const SCAN_LIMIT = 1000;
/** Ids per `in` filter, so a request URL stays short. */
const IN_CHUNK = 100;
/** A comparison with this excludes rows with no time. */
const ANY_TIME = '1970-01-01T00:00:00.000Z';

export interface CreateSummary {
  created: number;
  failed: number;
}

export async function createPlatformSendJobs(deps: PlatformSendDeps, brand: PlatformSendBrand): Promise<CreateSummary> {
  const summary: CreateSummary = { created: 0, failed: 0 };
  if (!brand.eligible.length) return summary;

  const { data, error } = await deps.db
    .from('content_items')
    .select('id, platform, scheduled_for')
    .eq('account_id', brand.accountId)
    .in('platform', brand.eligible)
    .eq('status', 'scheduled')
    .is('deleted_at', null)
    .gte('scheduled_for', ANY_TIME)
    .order('scheduled_for', { ascending: true })
    .limit(SCAN_LIMIT);
  if (error) throw new Error(`Platform jobs: content lookup failed: ${error.message}`);
  const items = (data ?? []) as Array<{ id: string; platform: string; scheduled_for: string }>;

  const have = new Set<string>();
  for (let start = 0; start < items.length; start += IN_CHUNK) {
    const { data: jobs, error: jobsError } = await deps.db
      .from('platform_send_jobs')
      .select('content_item_id')
      .eq('account_id', brand.accountId)
      .in('content_item_id', items.slice(start, start + IN_CHUNK).map((item) => item.id));
    if (jobsError) throw new Error(`Platform jobs: jobs lookup failed: ${jobsError.message}`);
    for (const job of (jobs ?? []) as Array<{ content_item_id: string }>) have.add(job.content_item_id);
  }

  for (const item of items) {
    if (have.has(item.id) || !isSendPlatform(item.platform)) continue;
    const { error: insertError } = await deps.db.from('platform_send_jobs').insert({
      account_id: brand.accountId,
      content_item_id: item.id,
      platform: item.platform,
      state: 'pending',
      scheduled_for: item.scheduled_for,
    });
    if (!insertError) summary.created += 1;
    // 23505: another run made it first.
    else if (insertError.code !== '23505') summary.failed += 1;
  }
  return summary;
}
