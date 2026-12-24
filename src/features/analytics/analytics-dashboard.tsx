'use client';

import { useState, useMemo } from 'react';
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeEmptyReason, hasPostResults, reconnectNote, summarisePostResults } from '@/lib/analytics/aggregations';
import type { DateRange } from '@/lib/analytics/types';

import { useAnalyticsData } from './hooks/use-analytics-data';
import { EmptyAnalyticsState } from './cards/empty-analytics-state';
import { PostPerformanceCard } from './cards/post-performance-card';
import { EngagementChart } from './charts/engagement-chart';
import { PlatformComparisonChart } from './charts/platform-comparison';
import { BestTimeHeatmap } from './charts/best-time-heatmap';

// ---------------------------------------------------------------------------
// Date range presets
// ---------------------------------------------------------------------------

type RangePreset = '7d' | '30d' | '90d';

function buildDateRange(preset: RangePreset): DateRange {
  const now = DateTime.now().setZone(DEFAULT_TIMEZONE);
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  return {
    start: now.minus({ days }).toISODate()!,
    end: now.toISODate()!,
  };
}

const RANGE_OPTIONS: Array<{ label: string; value: RangePreset }> = [
  { label: '7 days', value: '7d' },
  { label: '30 days', value: '30d' },
  { label: '90 days', value: '90d' },
];

const PLATFORM_LABELS: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram' };
const CONTENT_TYPE_LABELS: Record<string, string> = {
  instant_post: 'One-off post',
  event: 'Event',
  promotion: 'Promotion',
  weekly_recurring: 'Weekly',
  story: 'Story',
  unknown: 'Other',
};
const platformLabel = (value: string): string => PLATFORM_LABELS[value] ?? value;
const contentTypeLabel = (value: string): string => CONTENT_TYPE_LABELS[value] ?? value.replaceAll('_', ' ');

/** A failed read says so, so it never looks like there is nothing to show. */
function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--c-claret)' }}>
      <p>Your results could not be loaded.</p>
      <Button variant="secondary" size="md" className="max-md:min-h-11" type="button" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dashboard component
// ---------------------------------------------------------------------------

/**
 * Analytics dashboard with 4 tabbed views:
 * 1. Overview - summary cards + engagement chart
 * 2. By Platform - platform comparison bar chart (ANLY-03)
 * 3. By Content Type - content type comparison (ANLY-03)
 * 4. Best Times - 7x24 heatmap (ANLY-04)
 *
 * Empty states handled per ANLY-06.
 */
export function AnalyticsDashboard() {
  const [rangePreset, setRangePreset] = useState<RangePreset>('30d');
  const [activeTab, setActiveTab] = useState('overview');

  const dateRange = useMemo(() => buildDateRange(rangePreset), [rangePreset]);

  const query = useAnalyticsData(dateRange);
  const posts = useMemo(() => query.data?.posts ?? [], [query.data]);
  const platforms = query.data?.platforms ?? [];
  const contentTypes = query.data?.contentTypes ?? [];
  const bestTimes = query.data?.bestTimes ?? [];
  const truncated = query.data?.truncated;

  // Compute summary metrics from posts data. Reach and views need the results permissions
  // (tasks/SPEC-post-results.md); until Meta returns them the counts still show.
  const summary = useMemo(() => summarisePostResults(posts), [posts]);
  const missingReachNote = useMemo(() => reconnectNote(posts), [posts]);

  // Empty state reason for overview: a stored row with counts but no reach yet is still a result.
  const overviewEmptyReason = describeEmptyReason({
    publishJobCount: posts.length,
    snapshotCount: posts.filter(hasPostResults).length,
  });

  return (
    <div className="flex flex-col gap-6">
      {/* Date range selector */}
      <div className="flex items-center gap-2">
        {RANGE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => setRangePreset(opt.value)}
            className={`max-md:min-h-11 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              rangePreset === opt.value
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {truncated?.posts ? (
        <p role="status" className="text-sm text-muted-foreground">
          There are more posts in these dates than can be shown at once, so the oldest are left out of
          these figures. Choose a shorter range to see everything.
        </p>
      ) : null}
      {truncated?.bestTimes ? (
        <p role="status" className="text-sm text-muted-foreground">
          Best times use your most recent posts only: there are too many in the last year to read them all.
        </p>
      ) : null}

      {/* Tabbed views */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="h-auto flex-wrap max-md:[&_button]:min-h-11">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="platform">By Platform</TabsTrigger>
          <TabsTrigger value="content-type">By Content Type</TabsTrigger>
          <TabsTrigger value="best-times">Best Times</TabsTrigger>
        </TabsList>

        {/* Overview tab */}
        <TabsContent value="overview">
          {query.isError ? (
            <LoadError onRetry={() => void query.refetch()} />
          ) : query.isLoading ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">Loading your results...</p>
          ) : overviewEmptyReason ? (
            <EmptyAnalyticsState reason={overviewEmptyReason} />
          ) : (
            <div className="flex flex-col gap-6">
              <PostPerformanceCard {...summary} />
              {missingReachNote ? <p className="text-sm text-muted-foreground">{missingReachNote}</p> : null}
              <Card>
                <CardHeader>
                  <CardTitle>Engagement Over Time</CardTitle>
                </CardHeader>
                <CardContent>
                  <EngagementChart
                    data={posts}
                    loading={query.isLoading}
                  />
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>

        {/* By Platform tab */}
        <TabsContent value="platform">
          {query.isError ? (
            <LoadError onRetry={() => void query.refetch()} />
          ) : platforms.length === 0 && !query.isLoading ? (
            <EmptyAnalyticsState
              reason={describeEmptyReason({
                publishJobCount: posts.length,
                snapshotCount: platforms.length,
              })}
            />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Platform Comparison</CardTitle>
              </CardHeader>
              <CardContent>
                <PlatformComparisonChart
                  data={platforms.map(({ platform, ...totals }) => ({ name: platformLabel(platform), ...totals }))}
                  loading={query.isLoading}
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* By Content Type tab */}
        <TabsContent value="content-type">
          {query.isError ? (
            <LoadError onRetry={() => void query.refetch()} />
          ) : contentTypes.length === 0 && !query.isLoading ? (
            <EmptyAnalyticsState
              reason={describeEmptyReason({
                publishJobCount: posts.length,
                snapshotCount: contentTypes.length,
              })}
            />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Content Type Comparison</CardTitle>
              </CardHeader>
              <CardContent>
                <PlatformComparisonChart
                  data={contentTypes.map(({ contentType, ...totals }) => ({ name: contentTypeLabel(contentType), ...totals }))}
                  loading={query.isLoading}
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Best Times tab */}
        <TabsContent value="best-times">
          {query.isError ? (
            <LoadError onRetry={() => void query.refetch()} />
          ) : bestTimes.length === 0 && !query.isLoading ? (
            <EmptyAnalyticsState
              reason={describeEmptyReason({
                publishJobCount: posts.length,
                snapshotCount: bestTimes.length,
              })}
            />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Best Posting Times</CardTitle>
              </CardHeader>
              <CardContent>
                <BestTimeHeatmap
                  data={bestTimes}
                  loading={query.isLoading}
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
