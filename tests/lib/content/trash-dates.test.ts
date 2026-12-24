import { afterEach, describe, expect, it, vi } from 'vitest';

import { trashPurgedFrom } from '@/lib/content/trash-retention';
import { formatUkShortDate, formatUkShortDateTime } from '@/lib/utils/date';

afterEach(() => vi.useRealTimers());

describe('trashPurgedFrom', () => {
  it.each([
    ['removed before the run', '2026-12-01T02:00:00Z', '2026-12-08T03:15:00.000Z'],
    ['removed after the run', '2026-12-01T12:00:00Z', '2026-12-09T03:15:00.000Z'],
    ['kept over a clock change', '2026-10-24T11:00:00Z', '2026-11-01T03:15:00.000Z'],
  ])('is the first nightly run after seven days: %s', (_name, removedAt, expected) => {
    expect(trashPurgedFrom(removedAt)).toBe(expected);
  });
});

describe('short UK dates', () => {
  it('gives the year only when it is not this year, on the London calendar', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));

    expect(formatUkShortDateTime('2026-12-25T11:00:00Z')).toBe('Fri 25 Dec, 11:00');
    expect(formatUkShortDateTime('2027-01-01T11:00:00Z')).toBe('Fri 1 Jan 2027, 11:00');
    // 23:30 UTC in summer is the next day in London.
    expect(formatUkShortDate('2026-06-01T23:30:00Z')).toBe('Tue 2 Jun');
  });
});
