import { OwnerError } from '@/lib/errors/owner-message';
import type { CampaignPhaseType } from '@/types/campaigns';

export interface CampaignPhase {
  phaseType: CampaignPhaseType;
  phaseLabel: string;
  phaseStart: string;   // ISO date YYYY-MM-DD
  phaseEnd: string | null; // ISO date or null (single-day phases have no end)
  adsStopTime: string | null; // HH:MM — only set on day-of
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;
// An app limit, not a Meta one: Meta ad sets can run for much longer. Six weeks covers a
// four or five week test flight with room either side. Shared with the brief form.
export const MAX_EVERGREEN_DAYS = 45;

/**
 * Calculate campaign phases from start date, event date, and stop time.
 *
 * Phase structure:
 * - Run-up: startDate → eventDate − 2 days (only if gap ≥ 2 days)
 * - Day Before: eventDate − 1 day (always, unless same-day campaign)
 * - Day Of: eventDate (always)
 *
 * Degenerate cases (gap < 2 days) produce fewer phases.
 */
export function calculatePhases(
  startDate: string,
  eventDate: string,
  adsStopTime: string,
): CampaignPhase[] {
  const start = new Date(startDate);
  const event = new Date(eventDate);
  const daysBetween = Math.round(
    (event.getTime() - start.getTime()) / (1000 * 60 * 60 * 24),
  );

  if (daysBetween < 0) {
    throw new OwnerError(
      `startDate (${startDate}) must not be after eventDate (${eventDate})`,
    );
  }

  const addDays = (isoDate: string, n: number): string => {
    const d = new Date(isoDate);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  const dayOf: CampaignPhase = {
    phaseType: 'day-of',
    phaseLabel: 'Day Of',
    phaseStart: eventDate,
    phaseEnd: null,
    adsStopTime,
  };

  if (daysBetween === 0) {
    return [dayOf];
  }

  const dayBefore: CampaignPhase = {
    phaseType: 'day-before',
    phaseLabel: 'Day Before',
    phaseStart: addDays(eventDate, -1),
    phaseEnd: null,
    adsStopTime: null,
  };

  if (daysBetween === 1) {
    return [dayBefore, dayOf];
  }

  // 2+ days: full run-up
  const runUp: CampaignPhase = {
    phaseType: 'run-up',
    phaseLabel: 'Run-up',
    phaseStart: startDate,
    phaseEnd: addDays(eventDate, -2),
    adsStopTime: null,
  };

  return [runUp, dayBefore, dayOf];
}

export function calculateBudgetAwareEventPhases(
  startDate: string,
  eventDate: string,
  adsStopTime: string,
  budgetAmount: number,
): CampaignPhase[] {
  void budgetAmount;
  return calculatePhases(startDate, eventDate, adsStopTime);
}

export function calculateEvergreenPhases(
  startDate: string,
  endDate: string,
): CampaignPhase[] {
  const durationDays = calculateInclusiveDurationDays(startDate, endDate);

  if (durationDays > MAX_EVERGREEN_DAYS) {
    throw new OwnerError(`Evergreen campaigns can run for a maximum of ${MAX_EVERGREEN_DAYS} days.`);
  }

  return [
    {
      phaseType: 'evergreen',
      phaseLabel: 'Evergreen Test',
      phaseStart: startDate,
      phaseEnd: endDate,
      adsStopTime: null,
    },
  ];
}

export function calculateInclusiveDurationDays(startDate: string, endDate: string): number {
  const start = parseDateOnly(startDate, 'startDate');
  const end = parseDateOnly(endDate, 'endDate');
  const durationDays = Math.round((end.getTime() - start.getTime()) / MS_PER_DAY) + 1;

  if (durationDays < 1) {
    throw new OwnerError(`startDate (${startDate}) must not be after endDate (${endDate})`);
  }

  return durationDays;
}

function parseDateOnly(value: string, label: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new OwnerError(`${label} must be an ISO date in YYYY-MM-DD format.`);
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) {
    throw new OwnerError(`${label} is not a valid date.`);
  }

  return parsed;
}
