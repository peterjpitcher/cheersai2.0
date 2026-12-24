/**
 * The days the planner shows for a month: the page loads this range and the
 * calendar draws it, so they cannot drift apart. With no month in the address
 * it is the current month.
 */

import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';

/** Six weeks, Monday first: enough to hold any month. */
export const GRID_DAYS = 42;

export function plannerRange(
  month: string | undefined,
  zone: string = DEFAULT_TIMEZONE,
  now: DateTime = DateTime.now(),
): { monthStart: DateTime; monthEnd: DateTime; gridStart: DateTime; gridEnd: DateTime } {
  const parsed = month ? DateTime.fromFormat(month, 'yyyy-MM', { zone }) : null;
  const monthStart = (parsed?.isValid ? parsed : now.setZone(zone)).startOf('month');
  const gridStart = monthStart.startOf('week');
  // Calendar days, not hours, so a clock change cannot move the last day.
  const gridEnd = gridStart.plus({ days: GRID_DAYS - 1 }).endOf('day');
  return { monthStart, monthEnd: monthStart.endOf('month'), gridStart, gridEnd };
}
