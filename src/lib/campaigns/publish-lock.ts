import type { createServiceSupabaseClient } from '@/lib/supabase/service';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('publish-lock');

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

/**
 * One claim per campaign, held in publish_started_at, shared by every action that changes
 * what Meta holds: publish, resume, budget edit, check and delete. Pause never waits for it:
 * it marks a live claim cancelled, which stops the holder switching anything on while still
 * keeping everyone else out until that run ends or goes stale.
 *
 * How long a claim is honoured must stay longer than the maxDuration of the campaign pages
 * (300 seconds), so it can only be taken over once its run is dead.
 */
export const PUBLISH_STALE_MINUTES = 10;

export function staleBefore(now: Date = new Date()): string {
  return new Date(now.getTime() - PUBLISH_STALE_MINUTES * 60_000).toISOString();
}

/** The `or()` filter matching a campaign that no live claim holds. */
export function noLivePublishFilter(now: Date = new Date()): string {
  return `publish_started_at.is.null,publish_started_at.lt.${staleBefore(now)}`;
}

export function isPublishInProgress(publishStartedAt: string | null | undefined, now: Date = new Date()): boolean {
  return Boolean(publishStartedAt) && Date.parse(publishStartedAt as string) >= Date.parse(staleBefore(now));
}

// A claim is stamped on an even millisecond; the same claim cancelled is the odd one after it.
export function isClaimCancelled(stamp: string): boolean {
  return Date.parse(stamp) % 2 === 1;
}

function cancelledStamp(claim: string): string {
  return new Date(Date.parse(claim) + 1).toISOString();
}

/** Both forms a claim can take: still held, or cancelled by a pause. */
export function claimStamps(claim: string): string[] {
  return [claim, cancelledStamp(claim)];
}

/**
 * Claim a campaign in one conditional update and return the row as it stood at that moment.
 * Null when it cannot be claimed: held by another run, removed, or not in `status`.
 */
export async function claimPublish<Row>(
  supabase: SupabaseClientLike,
  campaignId: string,
  accountId: string,
  options: { columns: string; status?: string },
  now: Date = new Date(),
): Promise<{ claim: string; row: Row } | null> {
  const claim = new Date(now.getTime() - (now.getTime() % 2)).toISOString();
  let query = supabase
    .from('meta_campaigns')
    .update({ publish_started_at: claim })
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .is('archived_at', null)
    .or(noLivePublishFilter(now));
  if (options.status) query = query.eq('status', options.status);
  const { data, error } = await query.select(options.columns);

  if (error) throw new Error(`Could not start on this campaign: ${error.message}`);
  const row = Array.isArray(data) ? (data[0] as Row | undefined) : undefined;
  return row ? { claim, row } : null;
}

/** Whether this run still holds its claim: not paused, not taken over. */
export async function holdsClaim(
  supabase: SupabaseClientLike,
  campaignId: string,
  accountId: string,
  claim: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from('meta_campaigns')
    .select('id')
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .eq('publish_started_at', claim);
  if (error) throw new Error(`Could not check the campaign: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}

/** Mark a live claim cancelled. False when the claim was no longer there to cancel. */
export async function cancelClaim(
  supabase: SupabaseClientLike,
  campaignId: string,
  accountId: string,
  stamp: string,
): Promise<boolean> {
  if (isClaimCancelled(stamp)) return true;
  const { data, error } = await supabase
    .from('meta_campaigns')
    .update({ publish_started_at: cancelledStamp(stamp) })
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .eq('publish_started_at', stamp)
    .select('id');
  if (error) throw new Error(`Could not stop the run in progress: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}

/** Give the claim back. A failure is logged: the claim then lapses on its own. */
export async function releasePublish(
  supabase: SupabaseClientLike,
  campaignId: string,
  accountId: string,
  claim: string,
): Promise<void> {
  try {
    const { error } = await supabase
      .from('meta_campaigns')
      .update({ publish_started_at: null })
      .eq('id', campaignId)
      .eq('account_id', accountId)
      .in('publish_started_at', claimStamps(claim));
    if (error) logger.error('could not release the publish claim', toLoggableError(error), { campaignId });
  } catch (error) {
    logger.error('could not release the publish claim', toLoggableError(error), { campaignId });
  }
}
