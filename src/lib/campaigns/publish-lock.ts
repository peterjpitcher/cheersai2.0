import type { createServiceSupabaseClient } from '@/lib/supabase/service';

type SupabaseClientLike = ReturnType<typeof createServiceSupabaseClient>;

/**
 * How long a publish claim is honoured. It must stay longer than the maxDuration of the
 * campaign pages (300 seconds), so a claim can only be taken over once its run is dead.
 */
export const PUBLISH_STALE_MINUTES = 10;

function staleBefore(now: Date): string {
  return new Date(now.getTime() - PUBLISH_STALE_MINUTES * 60_000).toISOString();
}

/** The `or()` filter matching a campaign that no live publish holds. */
export function noLivePublishFilter(now: Date = new Date()): string {
  return `publish_started_at.is.null,publish_started_at.lt.${staleBefore(now)}`;
}

export function isPublishInProgress(publishStartedAt: string | null | undefined, now: Date = new Date()): boolean {
  return Boolean(publishStartedAt) && Date.parse(publishStartedAt as string) >= Date.parse(staleBefore(now));
}

/**
 * Claim a draft for publishing in one conditional update, so two clicks or two tabs cannot
 * both create it on Meta. Returns the claim stamp, or null when someone else holds it.
 */
export async function claimPublish(
  supabase: SupabaseClientLike,
  campaignId: string,
  accountId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const claim = now.toISOString();
  const { data, error } = await supabase
    .from('meta_campaigns')
    .update({ publish_started_at: claim })
    .eq('id', campaignId)
    .eq('account_id', accountId)
    .eq('status', 'DRAFT')
    .is('archived_at', null)
    .or(noLivePublishFilter(now))
    .select('id');

  if (error) throw new Error(`Could not start publishing: ${error.message}`);
  return Array.isArray(data) && data.length > 0 ? claim : null;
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
      .eq('publish_started_at', claim);
    if (error) console.error('[publish-lock] Could not release the publish claim', { campaignId, error: error.message });
  } catch (error) {
    console.error('[publish-lock] Could not release the publish claim', { campaignId, error });
  }
}
