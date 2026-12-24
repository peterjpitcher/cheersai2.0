/**
 * The one definition of every paid-ads figure. The sync, the optimiser, the campaign list and the
 * campaign page all work from these, so a number on screen can be traced here.
 *
 * Spend, impressions, reach and link clicks are Meta's own, stored by the performance sync for the
 * campaign window below.
 *
 * - Meta bookings: the single action type META_BOOKING_ACTION_TYPE, never a sum of Meta's
 *   overlapping names for one purchase.
 * - Bookings: the larger of Meta bookings and the bookings this app recorded in the campaign window.
 * - Cost per booking: spend / bookings, both over the campaign window.
 * - Conversion rate: bookings / link clicks, at most 100%.
 * - CTR: link clicks / impressions. CPC: spend / link clicks.
 */
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';

/**
 * A purchase on the website, reported by the Meta Pixel or Conversions API: the event the ad sets
 * optimise for. Meta also reports the same booking as `purchase` and `omni_purchase`, which are
 * totals across website, app, shop and offline purchases, so they are never added on top.
 */
export const META_BOOKING_ACTION_TYPE = 'offsite_conversion.fb_pixel_purchase';

export function linkCtr(linkClicks: number, impressions: number): number {
  return impressions > 0 ? (linkClicks / impressions) * 100 : 0;
}

export function linkCpc(spend: number, linkClicks: number): number {
  return linkClicks > 0 ? spend / linkClicks : 0;
}

export function costPerBooking(spend: number, bookings: number): number {
  return bookings > 0 ? spend / bookings : 0;
}

export function bookingRate(bookings: number, linkClicks: number): number {
  return linkClicks > 0 ? Math.min(100, (bookings / linkClicks) * 100) : 0;
}

export function formatPercentage(value: number): string {
  return `${value.toFixed(2)}%`;
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-GB');
}

export interface CampaignWindowInput {
  startDate?: string | null;
  endDate?: string | null;
  /** When the spend figures were read; null before the first sync. */
  lastSyncedAt?: Date | string | null;
}

/** The London calendar day of an instant. */
export function londonDay(at: Date = new Date()): string {
  return DateTime.fromJSDate(at, { zone: DEFAULT_TIMEZONE }).toISODate() as string;
}

/** The London days Meta is asked about: the campaign's start to its end, or today while it runs. */
export function insightsDateRange(startDate: string, endDate: string | null, now: Date = new Date()): { since: string; until: string } {
  const today = londonDay(now);
  const until = endDate && endDate < today ? endDate : today;
  return { since: startDate <= until ? startDate : until, until };
}

/** The first instant of a campaign, or null when it has no start date. */
export function campaignWindowStart(startDate: string | null | undefined): DateTime | null {
  if (!startDate) return null;
  const start = DateTime.fromISO(startDate, { zone: DEFAULT_TIMEZONE }).startOf('day');
  return start.isValid ? start : null;
}

/**
 * Whether a booking falls in the window the campaign's spend covers: from the start of its first
 * London day to the end of its last, and no later than the last sync, so that spend and bookings
 * always describe the same stretch of time.
 */
export function isInCampaignWindow(occurredAt: string, campaign: CampaignWindowInput): boolean {
  const at = DateTime.fromISO(occurredAt);
  if (!at.isValid) return false;
  const start = campaignWindowStart(campaign.startDate);
  if (start && at < start) return false;
  if (campaign.endDate && at > DateTime.fromISO(campaign.endDate, { zone: DEFAULT_TIMEZONE }).endOf('day')) return false;
  if (campaign.lastSyncedAt && at.toMillis() > new Date(campaign.lastSyncedAt).getTime()) return false;
  return true;
}
