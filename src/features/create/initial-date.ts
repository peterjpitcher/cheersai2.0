/**
 * The date the wizard was opened for (the "+" on a planner day), as a chosen
 * slot. Days and times are London ones.
 */

import { DateTime } from 'luxon';

import { DEFAULT_POST_TIME, DEFAULT_TIMEZONE, STORY_POST_TIME } from '@/lib/constants';
import type { ContentType, ScheduleSlot } from '@/types/content';

/** Null when the date is not a real one, or nothing can be scheduled on it any more. */
export function slotForDate(
  date: string | undefined,
  contentType: ContentType,
  now: DateTime = DateTime.now(),
): ScheduleSlot | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const local = now.setZone(DEFAULT_TIMEZONE);
  const usual = contentType === 'story' ? STORY_POST_TIME : DEFAULT_POST_TIME;
  let at = DateTime.fromISO(`${date}T${usual}`, { zone: DEFAULT_TIMEZONE });
  if (!at.isValid) return null;
  // Today after the usual time: the next full hour, if the day still has one.
  if (at <= local) at = local.plus({ hours: 1 }).startOf('hour');
  if (at.toISODate() !== date) return null;
  const time = at.toFormat('HH:mm');
  return { key: `manual:${date}:${time}`, date, time, source: 'manual' };
}
