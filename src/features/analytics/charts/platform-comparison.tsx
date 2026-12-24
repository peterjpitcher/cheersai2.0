'use client';

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from 'recharts';

import { Skeleton } from '@/components/ui/skeleton';

// ---------------------------------------------------------------------------
// Platform comparison grouped bar chart (ANLY-03)
// ---------------------------------------------------------------------------

/** One group of posts: a platform, or a kind of content. */
export interface ComparisonGroup {
  name: string;
  totalImpressions: number;
  totalEngagement: number;
  weightedEngagementRate: number | null;
  postCount: number;
}

interface PlatformComparisonChartProps {
  data: ComparisonGroup[];
  loading?: boolean;
}

interface ChartDataPoint {
  name: string;
  impressions: number;
  engagement: number;
  rate: string;
}

function prepareData(data: ComparisonGroup[]): ChartDataPoint[] {
  return data.map((d) => ({
    name: d.name,
    impressions: d.totalImpressions,
    engagement: d.totalEngagement,
    rate: d.weightedEngagementRate === null ? 'Not yet' : `${(d.weightedEngagementRate * 100).toFixed(1)}%`,
  }));
}

/**
 * Grouped bar chart comparing views and engagement across groups of posts.
 * The tooltip shows each group's engagement rate (interactions divided by people reached).
 */
export function PlatformComparisonChart({ data, loading }: PlatformComparisonChartProps) {
  if (loading) {
    return <Skeleton className="h-64 w-full rounded-lg" />;
  }

  const chartData = prepareData(data);

  if (chartData.length === 0) return null;

  return (
    <ResponsiveContainer width="100%" height={320}>
      <BarChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis
          dataKey="name"
          tick={{ fontSize: 12 }}
          className="fill-muted-foreground"
        />
        <YAxis
          tick={{ fontSize: 12 }}
          className="fill-muted-foreground"
          tickFormatter={(v: number) => v >= 1000 ? `${(v / 1000).toFixed(0)}K` : String(v)}
        />
        <Tooltip
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const d = payload[0]?.payload as ChartDataPoint | undefined;
            if (!d) return null;
            return (
              <div className="rounded-lg border border-border bg-popover p-3 shadow-md">
                <p className="text-sm font-medium text-foreground">{d.name}</p>
                <p className="text-xs text-muted-foreground">
                  Views: {d.impressions.toLocaleString("en-GB")}
                </p>
                <p className="text-xs text-muted-foreground">
                  Engagement: {d.engagement.toLocaleString("en-GB")}
                </p>
                <p className="text-sm font-semibold text-foreground">
                  Rate: {d.rate}
                </p>
              </div>
            );
          }}
        />
        <Legend />
        <Bar
          dataKey="impressions"
          fill="#1B4DB1"
          radius={[4, 4, 0, 0]}
          name="Views"
        />
        <Bar
          dataKey="engagement"
          fill="#1C7C43"
          radius={[4, 4, 0, 0]}
          name="Engagement"
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
