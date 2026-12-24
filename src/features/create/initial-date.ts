/**
 * The date the wizard was opened for (the "+" on a planner day), as a chosen
 * slot. Days and times are London ones.
 */

import { DateTime } from 'luxon';

import { DEFAULT_POST_TIME, DEFAULT_TIMEZONE, STORY_POST_TIME } from '@/lib/constants';
import type { ContentType, ScheduleSlot } from '@/types/content';

const isDay = (date: string | undefined): date is string => Boolean(date && /^\d{4}-\d{2}-\d{2}$/.test(date));

function usualTime(date: string, contentType: ContentType): DateTime {
  const usual = contentType === 'story' ? STORY_POST_TIME : DEFAULT_POST_TIME;
  return DateTime.fromISO(`${date}T${usual}`, { zone: DEFAULT_TIMEZONE });
}

/** True when the date asked for is today and there is no time left to post on it. */
export function noTimeLeftOn(date: string | undefined, contentType: ContentType, now: DateTime = DateTime.now()): boolean {
  if (!isDay(date)) return false;
  const local = now.setZone(DEFAULT_TIMEZONE);
  return local.toISODate() === date
    && usualTime(date, contentType) <= local
    && local.plus({ hours: 1 }).startOf('hour').toISODate() !== date;
}

/**
 * Null when the date is not a real one, or has gone. A day with no time left
 * gives the next day at the usual time.
 */
export function slotForDate(
  date: string | undefined,
  contentType: ContentType,
  now: DateTime = DateTime.now(),
): ScheduleSlot | null {
  if (!isDay(date)) return null;
  const local = now.setZone(DEFAULT_TIMEZONE);
  let at = usualTime(date, contentType);
  if (!at.isValid || date < local.toISODate()!) return null;
  if (noTimeLeftOn(date, contentType, now)) at = usualTime(local.plus({ days: 1 }).toISODate()!, contentType);
  // Today after the usual time: the next full hour.
  else if (at <= local) at = local.plus({ hours: 1 }).startOf('hour');
  const day = at.toISODate()!;
  const time = at.toFormat('HH:mm');
  return { key: `manual:${day}:${time}`, date: day, time, source: 'manual' };
}
