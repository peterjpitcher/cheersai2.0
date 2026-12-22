/**
 * Alerts about LinkedIn and Pinterest posts. Server only.
 *
 * notify-failures reads publish_jobs only, and these platforms never have a
 * publish job, so the sender raises its own alerts, as the Google cron does.
 *
 * One alert per incident: insertNotification only skips a repeat within 24
 * hours, so first look for an alert of the same kind for the same job raised
 * since the incident began (`since`).
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { insertNotification } from '@/lib/notifications/insert';
import type { SendPlatform } from '@/lib/platform-send/model';
import { PLATFORM_LABELS } from '@/lib/platforms/registry';

export const PLATFORM_ALERT_CATEGORIES = {
  failed: 'platform_post_failed',
  unconfirmed: 'platform_post_unconfirmed',
  reconnect: 'platform_reconnect_needed',
  held: 'platform_post_held',
} as const;
export type PlatformAlertKind = keyof typeof PLATFORM_ALERT_CATEGORIES;
export const PLATFORM_ALERT_RESOURCE = 'platform_send_job';

const TITLES: Record<PlatformAlertKind, (platform: string) => string> = {
  failed: (platform) => `A ${platform} post could not be sent`,
  unconfirmed: (platform) => `We could not confirm a ${platform} post`,
  reconnect: (platform) => `${platform} needs to be reconnected`,
  held: (platform) => `A ${platform} post is on hold`,
};

export type PlatformAlertResult = 'raised' | 'already_raised' | 'failed';

export async function raisePlatformAlert(
  db: SupabaseClient,
  {
    accountId,
    jobId,
    platform,
    kind,
    body,
    since,
  }: { accountId: string; jobId: string; platform: SendPlatform; kind: PlatformAlertKind; body: string; since: string },
): Promise<PlatformAlertResult> {
  const category = PLATFORM_ALERT_CATEGORIES[kind];

  const { data: existing, error: lookupError } = await db
    .from('notifications')
    .select('id')
    .eq('account_id', accountId)
    .eq('category', category)
    .eq('resource_type', PLATFORM_ALERT_RESOURCE)
    .eq('resource_id', jobId)
    .gte('created_at', since)
    .limit(1);
  if (lookupError) return 'failed';
  if (Array.isArray(existing) && existing.length > 0) return 'already_raised';

  const result = await insertNotification({
    supabase: db,
    accountId,
    category,
    title: TITLES[kind](PLATFORM_LABELS[platform]),
    body,
    resourceType: PLATFORM_ALERT_RESOURCE,
    resourceId: jobId,
  });
  if (result.status === 'failed') return 'failed';
  return result.status === 'duplicate' ? 'already_raised' : 'raised';
}
