/**
 * How campaign screens word times and Meta's codes, so the list and the campaign page agree.
 * Figures are formatted by the functions in `figures.ts` and `formatPounds`.
 */
import { formatUkShortDateTime } from '@/lib/utils/date';

/** A moment in UK time, whichever machine renders the page. */
export function formatSyncedAt(value: Date | null | undefined): string {
  return value ? formatUkShortDateTime(value) : 'Never';
}

/** A code such as CAMPAIGN_PAUSED as "Campaign paused". */
export function metaStatusLabel(value: string | null | undefined): string {
  const words = value?.trim().replaceAll('_', ' ').toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Not reported';
}

/**
 * A wide table as a stack of cards below `md`, so a phone shows every figure without scrolling
 * sideways. Each cell names its column in `data-label`.
 */
export const STACKED_TABLE = 'max-md:block max-md:[&_tbody]:block max-md:[&_thead]:hidden';
export const STACKED_ROW = 'max-md:grid max-md:grid-cols-2';
export const STACKED_CELL =
  'max-md:block max-md:min-w-0 max-md:text-left max-md:before:block max-md:before:text-xs max-md:before:font-normal max-md:before:opacity-70 max-md:before:content-[attr(data-label)]';
/** A cell that takes the whole card width: the name, or the actions. */
export const STACKED_WIDE_CELL = 'max-md:col-span-2 max-md:block max-md:min-w-0';
