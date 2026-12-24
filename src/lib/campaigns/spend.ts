/**
 * What a campaign is about to spend, in the words the owner confirms. Safe to use in the
 * browser and on the server.
 */
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';

export interface SpendTerms {
  budgetType: string;
  budgetAmount: number;
  startDate: string;
  endDate: string | null;
}

export function formatPounds(amount: number): string {
  return `£${amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatSpendDay(date: string): string {
  return DateTime.fromISO(date, { zone: DEFAULT_TIMEZONE }).setLocale('en-GB').toFormat('d MMMM yyyy');
}

/** Days the campaign runs, counting both ends; null when there is no end date. */
export function spendDays(startDate: string, endDate: string | null): number | null {
  if (!endDate) return null;
  const start = DateTime.fromISO(startDate, { zone: DEFAULT_TIMEZONE });
  const end = DateTime.fromISO(endDate, { zone: DEFAULT_TIMEZONE });
  if (!start.isValid || !end.isValid || end < start) return null;
  return Math.round(end.diff(start, 'days').days) + 1;
}

export function describeSpend(terms: SpendTerms, campaignKind?: string): string {
  const days = spendDays(terms.startDate, terms.endDate);
  const from = formatSpendDay(terms.startDate);
  const rolling = campaignKind === 'food_booking' ? ' Further weeks of ads can be added until you pause it.' : '';
  if (!terms.endDate || days === null) {
    return terms.budgetType === 'DAILY'
      ? `${formatPounds(terms.budgetAmount)} a day from ${from}, with no end date: it spends until you pause it.${rolling}`
      : `${formatPounds(terms.budgetAmount)} in total from ${from}.${rolling}`;
  }
  const dates = `from ${from} to ${formatSpendDay(terms.endDate)}`;
  return terms.budgetType === 'DAILY'
    ? `${formatPounds(terms.budgetAmount)} a day ${dates}, about ${formatPounds(terms.budgetAmount * days)} in total.${rolling}`
    : `${formatPounds(terms.budgetAmount)} in total ${dates}.${rolling}`;
}

/** True only when the owner confirmed exactly what is saved, compared in whole pence. */
export function spendMatches(confirmed: SpendTerms | null | undefined, saved: SpendTerms): boolean {
  if (!confirmed) return false;
  return (
    confirmed.budgetType === saved.budgetType &&
    Math.round(Number(confirmed.budgetAmount) * 100) === Math.round(Number(saved.budgetAmount) * 100) &&
    confirmed.startDate === saved.startDate &&
    (confirmed.endDate || null) === (saved.endDate || null)
  );
}
