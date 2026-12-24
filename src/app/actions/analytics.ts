'use server';

import { unstable_rethrow } from 'next/navigation';

import { requireAuthContext } from '@/lib/auth/server';
import {
  getPostAnalytics,
  getEngagementByPlatform,
  getEngagementByContentType,
  getBestDayTimeSlots,
} from '@/lib/analytics/queries';
import type {
  DateRange,
  PostAnalytics,
  PlatformEngagement,
  ContentTypePerformance,
  BestTimeSlot,
} from '@/lib/analytics/types';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('analytics-action');

// ---------------------------------------------------------------------------
// Analytics server actions — wraps query functions with auth context
// ---------------------------------------------------------------------------

/**
 * Fetch per-post analytics for the authenticated account.
 */
export async function getAnalyticsData(
  dateRange: DateRange,
): Promise<{ data?: PostAnalytics[]; error?: string }> {
  try {
    const { accountId } = await requireAuthContext();
    const data = await getPostAnalytics(accountId, dateRange);
    return { data };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('getAnalyticsData error', toLoggableError(err));
    return { error: 'Failed to load analytics data' };
  }
}

/**
 * Fetch platform-level engagement comparison.
 */
export async function getPlatformComparison(
  dateRange: DateRange,
): Promise<{ data?: PlatformEngagement[]; error?: string }> {
  try {
    const { accountId } = await requireAuthContext();
    const data = await getEngagementByPlatform(accountId, dateRange);
    return { data };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('getPlatformComparison error', toLoggableError(err));
    return { error: 'Failed to load platform comparison' };
  }
}

/**
 * Fetch content-type-level engagement comparison.
 */
export async function getContentTypeComparison(
  dateRange: DateRange,
): Promise<{ data?: ContentTypePerformance[]; error?: string }> {
  try {
    const { accountId } = await requireAuthContext();
    const data = await getEngagementByContentType(accountId, dateRange);
    return { data };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('getContentTypeComparison error', toLoggableError(err));
    return { error: 'Failed to load content type comparison' };
  }
}

/**
 * Fetch best day/time slots for posting.
 */
export async function getBestTimes(): Promise<{ data?: BestTimeSlot[]; error?: string }> {
  try {
    const { accountId } = await requireAuthContext();
    const data = await getBestDayTimeSlots(accountId);
    return { data };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('getBestTimes error', toLoggableError(err));
    return { error: 'Failed to load best posting times' };
  }
}
