/**
 * Supabase queries for analytics dashboard data.
 * Uses service-role client for cross-table joins.
 * All functions are account-scoped for data isolation.
 */

import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { aggregateByPlatform, aggregateByContentType, computeBestTimeSlots } from './aggregations';
import { readCapped } from './read-capped';
import type { AnalyticsResults, DateRange, PostAnalytics } from './types';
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

/** The most post results one screen reads. Past it, the newest are kept and the page says so. */
export const ANALYTICS_ROW_CAP = 5_000;
/** Best times are worked out from the last year of posts. */
const BEST_TIMES_DAYS = 365;

interface BestTimeRow {
  reach: number | null;
  engagement_count: number | null;
  publish_jobs: { content_items: { scheduled_for: string | null } | null } | null;
}

async function readPostAnalytics(accountId: string, dateRange: DateRange) {
  const supabase = createServiceSupabaseClient();
  const { rows, truncated } = await readCapped<AnalyticsSnapshotRow>(
    ANALYTICS_ROW_CAP,
    (from, to) =>
      supabase
        .from('analytics_snapshots')
        .select(
          'publish_job_id, platform, impressions, reach, engagement_count, engagement_rate, clicks, shares, comments, snapshot_date, publish_jobs(content_item_id, content_items(content_type, scheduled_for))',
        )
        .eq('account_id', accountId)
        .gte('snapshot_date', dateRange.start)
        .lte('snapshot_date', dateRange.end)
        .order('snapshot_date', { ascending: false })
        .order('publish_job_id')
        .order('id')
        .range(from, to)
        .returns<AnalyticsSnapshotRow[]>(),
    'your post results',
  );
  return { posts: rows.map(mapSnapshotToPostAnalytics), truncated };
}

/** Best day and hour slots over the last year, timed from each post's content item. */
async function readBestTimes(accountId: string) {
  const supabase = createServiceSupabaseClient();
  const since = DateTime.now().setZone(DEFAULT_TIMEZONE).minus({ days: BEST_TIMES_DAYS }).toISODate()!;
  const { rows, truncated } = await readCapped<BestTimeRow>(
    ANALYTICS_ROW_CAP,
    (from, to) =>
      supabase
        .from('analytics_snapshots')
        .select('reach, engagement_count, publish_jobs(content_items(scheduled_for))')
        .eq('account_id', accountId)
        .gte('snapshot_date', since)
        .order('snapshot_date', { ascending: false })
        .order('publish_job_id')
        .order('id')
        .range(from, to)
        .returns<BestTimeRow[]>(),
    'your best posting times',
  );
  const items = rows.flatMap((row) => {
    const scheduledFor = row.publish_jobs?.content_items?.scheduled_for;
    return scheduledFor ? [{ scheduledFor, reach: row.reach, engagementCount: row.engagement_count }] : [];
  });
  return { slots: computeBestTimeSlots(items), truncated };
}

/**
 * The whole Analytics page: the posts in the date range, read once and totalled three ways, and
 * the best times, which do not follow the date range. The two reads run together.
 */
export async function getAnalyticsResults(accountId: string, dateRange: DateRange): Promise<AnalyticsResults> {
  const [range, best] = await Promise.all([
    readPostAnalytics(accountId, dateRange),
    readBestTimes(accountId),
  ]);
  return {
    posts: range.posts,
    platforms: aggregateByPlatform(range.posts),
    contentTypes: aggregateByContentType(range.posts),
    bestTimes: best.slots,
    truncated: { posts: range.truncated, bestTimes: best.truncated },
  };
}
