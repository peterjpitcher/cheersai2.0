/**
 * Pure aggregation functions for analytics data transformation.
 * No database access -- these operate on in-memory data only.
 * Used by query functions and the analytics dashboard UI.
 */

import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';

import type {
  PostAnalytics,
  PlatformEngagement,
  ContentTypePerformance,
  BestTimeSlot,
  AnalyticsEmptyReason,
} from './types';

/**
 * Engagement rate, the one definition every analytics figure uses: interactions divided by people
 * reached, over only the posts Meta returned reach for, so both halves come from the same posts.
 * Null when no post has reach: views are not people, so they are never used in its place.
 */
export function engagementRate(
  rows: Array<{ reach: number | null; engagementCount: number | null }>,
): number | null {
  const rated = rows.filter((row) => row.reach !== null && row.reach > 0);
  const reach = rated.reduce((total, row) => total + (row.reach ?? 0), 0);
  return reach > 0 ? rated.reduce((total, row) => total + (row.engagementCount ?? 0), 0) / reach : null;
}

const sumOf = (values: Array<number | null>): number =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const totalsOf = (rows: PostAnalytics[]) => ({
  totalImpressions: sumOf(rows.map((row) => row.impressions)),
  totalEngagement: sumOf(rows.map((row) => row.engagementCount)),
  weightedEngagementRate: engagementRate(rows),
  postCount: rows.length,
});

/** Totals and engagement rate for each platform. */
export function aggregateByPlatform(rows: PostAnalytics[]): PlatformEngagement[] {
  return Array.from(groupBy(rows, (row) => row.platform), ([platform, group]) => ({
    platform: platform as PlatformEngagement['platform'],
    ...totalsOf(group),
  }));
}

/** Totals and engagement rate for each content type; rows without one are "unknown". */
export function aggregateByContentType(rows: PostAnalytics[]): ContentTypePerformance[] {
  return Array.from(groupBy(rows, (row) => row.contentType ?? 'unknown'), ([contentType, group]) => ({
    contentType,
    ...totalsOf(group),
  }));
}

export interface PostResultsSummary {
  impressions: number;
  /** People reached; null until Meta has returned reach for at least one post. */
  reach: number | null;
  /** Null until Meta has returned reach for at least one post. */
  engagementRate: number | null;
  clicks: number;
  postCount: number;
}

/** The Analytics overview's totals. */
export function summarisePostResults(rows: PostAnalytics[]): PostResultsSummary {
  return {
    impressions: sumOf(rows.map((row) => row.impressions)),
    reach: rows.some((row) => row.reach !== null) ? sumOf(rows.map((row) => row.reach)) : null,
    engagementRate: engagementRate(rows),
    clicks: sumOf(rows.map((row) => row.clicks)),
    postCount: rows.length,
  };
}

/** Whether a stored row carries any result yet: counts arrive before reach and views do. */
export function hasPostResults(row: PostAnalytics): boolean {
  return [row.impressions, row.reach, row.engagementCount, row.clicks, row.shares, row.comments].some(
    (value) => value !== null,
  );
}

/**
 * What the overview says when a platform's posts have no reach yet, which means its connection
 * lacks the results permissions (tasks/SPEC-post-results.md), or null when nothing is missing.
 * Only Facebook posts carry links, so link clicks are named only for Facebook.
 */
export function reconnectNote(rows: PostAnalytics[]): string | null {
  const platforms = (['facebook', 'instagram'] as const).filter(
    (platform) => rows.some((row) => row.platform === platform) && !rows.some((row) => row.platform === platform && row.reach !== null),
  );
  if (!platforms.length) return null;
  const figures = platforms.includes('facebook') ? 'People reached and link clicks' : 'People reached';
  const cards = platforms.map((platform) => (platform === 'facebook' ? 'Facebook Page' : 'Instagram Business'));
  return `${figures} will show once the results permissions are granted: open Connections and click Update connection on the ${cards.join(' and ')} card${cards.length > 1 ? 's' : ''}.`;
}

/**
 * The five day-of-week and hour slots (UK time) with the highest engagement rate, each slot's
 * rate worked out over all of its posts together. Slots where no post has reach are left out.
 */
export function computeBestTimeSlots(
  items: Array<{ scheduledFor: string; reach: number | null; engagementCount: number | null }>,
): BestTimeSlot[] {
  const timed = items.flatMap((item) => {
    const at = DateTime.fromISO(item.scheduledFor, { zone: DEFAULT_TIMEZONE });
    // Luxon weekday 1 to 7 is Monday to Sunday; the slot uses 0 for Sunday.
    return at.isValid ? [{ ...item, dayOfWeek: at.weekday % 7, hour: at.hour }] : [];
  });

  const slots: BestTimeSlot[] = [];
  for (const group of groupBy(timed, (item) => `${item.dayOfWeek}-${item.hour}`).values()) {
    const rated = group.filter((item) => item.reach !== null && item.reach > 0);
    const rate = engagementRate(rated);
    if (rate === null) continue;
    slots.push({ dayOfWeek: group[0].dayOfWeek, hour: group[0].hour, avgEngagementRate: rate, postCount: rated.length });
  }

  return slots.sort((a, b) => b.avgEngagementRate - a.avgEngagementRate).slice(0, 5);
}

/**
 * Describe why analytics data is empty or unavailable.
 * Returns a descriptive reason string per ANLY-06, or null when data is present.
 */
export function describeEmptyReason(context: {
  publishJobCount: number;
  snapshotCount: number;
  isConnected?: boolean;
}): AnalyticsEmptyReason {
  // Platform not connected takes priority
  if (context.isConnected === false) {
    return 'platform_not_connected';
  }

  // No published content at all
  if (context.publishJobCount === 0 && context.snapshotCount === 0) {
    return 'no_published_content';
  }

  // Published content exists but no metrics yet
  if (context.publishJobCount > 0 && context.snapshotCount === 0) {
    return 'no_metrics_yet';
  }

  // Data is present
  return null;
}
