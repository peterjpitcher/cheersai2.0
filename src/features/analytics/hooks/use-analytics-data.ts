'use client';

import { useQuery } from '@tanstack/react-query';

import { getAnalyticsData } from '@/app/actions/analytics';
import type { DateRange } from '@/lib/analytics/types';

const STALE_TIME = 60_000; // 1 minute

/** Everything the Analytics page shows for the current brand and date range, in one request. */
export function useAnalyticsData(dateRange: DateRange) {
  return useQuery({
    queryKey: ['analytics', dateRange.start, dateRange.end],
    queryFn: async () => {
      const result = await getAnalyticsData(dateRange);
      if (result.error || !result.data) throw new Error(result.error ?? 'Failed to load analytics data');
      return result.data;
    },
    staleTime: STALE_TIME,
    refetchOnWindowFocus: false,
  });
}
