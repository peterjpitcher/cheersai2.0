/**
 * Bookings per campaign for the campaign list and the campaign page: the same attribution and the
 * same campaign window as the optimiser (see figures.ts).
 */
import { readCapped } from '@/lib/analytics/read-capped';
import { campaignWindowStart } from '@/lib/campaigns/figures';
import {
  buildBlendedBookingSignals,
  type BookingConversionEventForOptimisation,
  type OptimisationCampaignRow,
} from '@/lib/campaigns/optimisation';
import type { createServiceSupabaseClient } from '@/lib/supabase/service';

export const BOOKING_READ_CAP = 10_000;

export async function loadCampaignBookingStats(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  accountId: string,
  campaigns: OptimisationCampaignRow[],
): Promise<{ stats: Map<string, { bookings: number; value: number }>; truncated: boolean }> {
  const starts = campaigns
    .map((campaign) => campaignWindowStart(campaign.start_date)?.toMillis())
    .filter((value): value is number => value !== undefined);
  if (starts.length === 0) return { stats: new Map(), truncated: false };
  const since = new Date(Math.min(...starts)).toISOString();

  // Newest first, so anything cut off is the oldest.
  const { rows, truncated } = await readCapped<BookingConversionEventForOptimisation>(
    BOOKING_READ_CAP,
    (from, to) =>
      supabase
        .from('booking_conversion_events')
        .select('booking_id, booking_type, event_id, event_slug, utm_campaign, utm_content, fbclid, gclid, short_code, value, occurred_at')
        .eq('account_id', accountId)
        .gte('occurred_at', since)
        .order('occurred_at', { ascending: false })
        .order('booking_id', { ascending: true })
        .range(from, to),
    'the tracked bookings',
  );

  const signals = buildBlendedBookingSignals(campaigns, rows);
  return {
    stats: new Map(Array.from(signals.entries()).map(([campaignId, signal]) => [
      campaignId,
      { bookings: signal.firstPartyBookings, value: signal.firstPartyBookingValue },
    ])),
    truncated,
  };
}
