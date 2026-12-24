/**
 * Supabase queries for analytics dashboard data.
 * Uses service-role client for cross-table joins.
 * All functions are account-scoped for data isolation.
 */

import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { aggregateByPlatform, aggregateByContentType, computeBestTimeSlots } from './aggregations';
import type {
  DateRange,
  PostAnalytics,
  PlatformEngagement,
  ContentTypePerformance,
  BestTimeSlot,
} from './types';
import type { MetaPlatform } from '@/lib/platforms/registry';

// ---------------------------------------------------------------------------
// Raw DB row types (snake_case)
// ---------------------------------------------------------------------------

interface AnalyticsSnapshotRow {
  publish_job_id: string;
  platform: MetaPlatform;
  impressions: number | null;
  reach: number | null;
  engagement_count: number | null;
  engagement_rate: number | null;
  clicks: number | null;
  shares: number | null;
  comments: number | null;
  snapshot_date: string;
  publish_jobs: {
    content_item_id: string | null;
    content_items: {
      content_type: string | null;
      scheduled_for: string | null;
    } | null;
  } | null;
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

function mapSnapshotToPostAnalytics(row: AnalyticsSnapshotRow): PostAnalytics {
  return {
    publishJobId: row.publish_job_id,
    platform: row.platform,
    impressions: row.impressions,
    reach: row.reach,
    engagementCount: row.engagement_count,
    engagementRate: row.engagement_rate,
    clicks: row.clicks,
    shares: row.shares,
    comments: row.comments,
    snapshotDate: row.snapshot_date,
    contentItemId: row.publish_jobs?.content_item_id ?? null,
    contentType: row.publish_jobs?.content_items?.content_type ?? null,
    scheduledFor: row.publish_jobs?.content_items?.scheduled_for ?? null,
  };
}

// ---------------------------------------------------------------------------
// Query functions
// ---------------------------------------------------------------------------

/**
 * Fetch per-post analytics for an account within a date range.
 * Joins analytics_snapshots -> publish_jobs -> content_items for content metadata.
 */
export async function getPostAnalytics(
  accountId: string,
  dateRange: DateRange,
): Promise<PostAnalytics[]> {
  const supabase = createServiceSupabaseClient();

  const { data, error } = await supabase
    .from('analytics_snapshots')
    .select(
      'publish_job_id, platform, impressions, reach, engagement_count, engagement_rate, clicks, shares, comments, snapshot_date, publish_jobs(content_item_id, content_items(content_type, scheduled_for))',
    )
    .eq('account_id', accountId)
    .gte('snapshot_date', dateRange.start)
    .lte('snapshot_date', dateRange.end)
    .returns<AnalyticsSnapshotRow[]>();

  if (error || !data) {
    throw new Error(`Failed to fetch post analytics: ${error?.message ?? 'no data returned'}`);
  }

  return data.map(mapSnapshotToPostAnalytics);
}

/**
 * Get engagement aggregated by platform for an account within a date range.
 */
export async function getEngagementByPlatform(
  accountId: string,
  dateRange: DateRange,
): Promise<PlatformEngagement[]> {
  const posts = await getPostAnalytics(accountId, dateRange);
  return aggregateByPlatform(posts);
}

/**
 * Get engagement aggregated by content type for an account within a date range.
 */
export async function getEngagementByContentType(
  accountId: string,
  dateRange: DateRange,
): Promise<ContentTypePerformance[]> {
  const posts = await getPostAnalytics(accountId, dateRange);
  return aggregateByContentType(posts);
}

/**
 * Get top 5 best-performing day-of-week + hour slots for an account.
 * Uses all-time analytics_snapshots, timed from each post's content item.
 */
export async function getBestDayTimeSlots(accountId: string): Promise<BestTimeSlot[]> {
  const supabase = createServiceSupabaseClient();

  const { data, error } = await supabase
    .from('analytics_snapshots')
    .select(
      'engagement_rate, publish_jobs(content_items(scheduled_for))',
    )
    .eq('account_id', accountId)
    .returns<Array<{
      engagement_rate: number | null;
      publish_jobs: { content_items: { scheduled_for: string | null } | null } | null;
    }>>();

  if (error || !data) {
    throw new Error(`Failed to fetch best time slots: ${error?.message ?? 'no data returned'}`);
  }

  const items = data.flatMap((row) => {
    const scheduledFor = row.publish_jobs?.content_items?.scheduled_for;
    return scheduledFor ? [{ scheduledFor, engagementRate: row.engagement_rate }] : [];
  });

  return computeBestTimeSlots(items);
}
