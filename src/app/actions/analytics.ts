'use server';

import { unstable_rethrow } from 'next/navigation';

import { requireAuthContext } from '@/lib/auth/server';
import { getAnalyticsResults } from '@/lib/analytics/queries';
import type { AnalyticsResults, DateRange } from '@/lib/analytics/types';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('analytics-action');

/**
 * Everything the Analytics page shows, in one call: server actions run one after another in the
 * browser, so one per tab made the page wait for each in turn.
 */
export async function getAnalyticsData(
  dateRange: DateRange,
): Promise<{ data?: AnalyticsResults; error?: string }> {
  try {
    const { accountId } = await requireAuthContext();
    const data = await getAnalyticsResults(accountId, dateRange);
    return { data };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('getAnalyticsData error', toLoggableError(err));
    return { error: 'Failed to load analytics data' };
  }
}
