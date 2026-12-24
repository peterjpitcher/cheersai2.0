import type { SupabaseClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';

import { staleBefore } from '@/lib/campaigns/publish-lock';
import { DEFAULT_TIMEZONE } from '@/lib/constants';

/**
 * Counts the brand's Meta campaigns that can still spend. Disconnecting Meta
 * Ads and offboarding a brand both refuse while this is above zero, because
 * once the ads token is deleted the app could no longer pause them.
 *
 * Removed campaigns are left out: they were only hidden once Meta confirmed they were
 * stopped. A campaign can still spend when:
 * - something holds its claim, so a publish, resume or edit may be switching it on; or
 * - it needs attention, whatever its dates, because nobody knows what Meta is doing; or
 * - it is a food booking campaign that is on, because weeks are added past its end date; or
 * - either view says it is on: `status` is the app's view and `meta_status` is
 *   what Meta last reported, which differs when a campaign is switched on or off
 *   in Ads Manager until the next sync brings `status` into line; and
 * - its end date has not passed. Rows stay ACTIVE after the end date (Meta
 *   stops delivery, the row is not updated), so only a campaign with no end
 *   date, or one ending today or later, counts. "Today" is the London calendar
 *   day: a campaign ending today still spends today, and at 00:30 BST one that
 *   ended yesterday no longer counts even though it is still yesterday in UTC.
 *
 * Always scoped to one account. Throws when the lookup fails, so callers fail
 * closed rather than deleting a token they could not check.
 */
export async function countCampaignsThatCanSpend(
  service: SupabaseClient,
  accountId: string,
  now: Date = new Date(),
): Promise<number> {
  const today = DateTime.fromJSDate(now).setZone(DEFAULT_TIMEZONE).toISODate();
  if (!today) throw new Error('meta_campaigns lookup failed: could not resolve today in London');

  // A publish, resume or edit in flight can switch something on whatever the row says yet.
  const running = `publish_started_at.gte.${staleBefore(now)}`;
  // Two or() filters are ANDed by PostgREST: (may be on) AND (not certainly over).
  const { count, error } = await service
    .from('meta_campaigns')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .is('archived_at', null)
    .or(`status.eq.ACTIVE,status.eq.NEEDS_ATTENTION,meta_status.eq.ACTIVE,meta_status.eq.IN_PROCESS,meta_status.eq.WITH_ISSUES,${running}`)
    .or(`end_date.is.null,end_date.gte.${today},status.eq.NEEDS_ATTENTION,campaign_kind.eq.food_booking,${running}`);
  if (error) throw new Error(`meta_campaigns lookup failed: ${error.message}`);

  return count ?? 0;
}
