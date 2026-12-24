import { DateTime } from 'luxon';

/** Days a deleted post stays restorable before the nightly purge removes it. */
export const TRASH_RETENTION_DAYS = 7;

/**
 * The moment a removed post may first be purged. Counted in UTC, so the screen
 * and the nightly purge agree across a clock change.
 */
export function trashKeptUntil(removedAt: string): string | null {
  return DateTime.fromISO(removedAt, { zone: 'utc' }).plus({ days: TRASH_RETENTION_DAYS }).toISO();
}
