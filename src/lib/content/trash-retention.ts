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

/** When the nightly purge runs, UTC. Matches the schedule in vercel.json. */
export const PURGE_AT_UTC = { hour: 3, minute: 15 } as const;

/** The first nightly run at or after the moment the post may be purged. */
export function trashPurgedFrom(removedAt: string): string | null {
  const keptUntil = trashKeptUntil(removedAt);
  if (!keptUntil) return null;
  const due = DateTime.fromISO(keptUntil, { zone: 'utc' });
  const run = due.set({ ...PURGE_AT_UTC, second: 0, millisecond: 0 });
  return (run < due ? run.plus({ days: 1 }) : run).toISO();
}
