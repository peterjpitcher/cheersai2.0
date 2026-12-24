import { DateTime } from "luxon";

import { DEFAULT_TIMEZONE } from "@/lib/constants";

/**
 * Format a Date as a friendly 12-hour time string (e.g. "6pm", "1:30pm").
 * Converts to the project default timezone before formatting.
 */
export function formatFriendlyTime(date: Date): string {
  const zoned = DateTime.fromJSDate(date, { zone: DEFAULT_TIMEZONE });
  return formatFriendlyTimeFromZoned(zoned);
}

/**
 * Format a Luxon DateTime (already zoned) as a friendly 12-hour time string.
 */
export function formatFriendlyTimeFromZoned(zoned: DateTime): string {
  const hours = zoned.hour;
  const minutes = zoned.minute;
  const suffix = hours >= 12 ? "pm" : "am";
  const hour12 = ((hours + 11) % 12) + 1;
  if (minutes === 0) {
    return `${hour12}${suffix}`;
  }
  const minuteStr = minutes.toString().padStart(2, "0");
  return `${hour12}:${minuteStr}${suffix}`;
}

/**
 * Ordinal suffix for a day of the month: 1 -> "st", 2 -> "nd", 3 -> "rd",
 * 11/12/13 -> "th", etc.
 */
export function ordinalSuffix(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return "th";
  }
  switch (day % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

/**
 * Format an event date as "Friday 17th July" — weekday, ordinal day, full
 * month, no year. Proper case (en-GB) for use in body copy; callers wanting the
 * uppercase overlay form should `.toUpperCase()` the result.
 *
 * Accepts a Luxon DateTime, a JS Date, or an ISO string. Always resolves in the
 * project default timezone (Europe/London) unless overridden, so a late-evening
 * UTC instant renders on the correct local calendar day.
 */
export function formatEventDateLong(
  input: DateTime | Date | string,
  options?: { zone?: string },
): string {
  const zone = options?.zone ?? DEFAULT_TIMEZONE;
  let dt: DateTime;
  if (DateTime.isDateTime(input)) {
    dt = input.setZone(zone);
  } else if (input instanceof Date) {
    dt = DateTime.fromJSDate(input, { zone });
  } else {
    dt = DateTime.fromISO(input, { zone });
  }
  dt = dt.setLocale("en-GB");
  const weekday = dt.toFormat("cccc");
  const month = dt.toFormat("LLLL");
  return `${weekday} ${dt.day}${ordinalSuffix(dt.day)} ${month}`;
}

/**
 * Read an ISO string as a date and time on the Europe/London clock (en-GB), or
 * null when it is missing or not a valid date. An instant ("...Z" or with an
 * offset) is converted to London time; a string with no offset is taken as
 * London wall-clock time.
 *
 * Use this instead of a bare `DateTime.fromISO(value)` in anything that renders
 * on the server. That converts to the runtime's zone, which is UTC on Vercel,
 * so a 7pm event in British Summer Time (18:00 UTC) reads as 6pm there but as
 * 7pm on a London laptop.
 */
export function parseIsoInLondon(value: string | null | undefined): DateTime | null {
  if (!value) return null;
  const parsed = DateTime.fromISO(value, { zone: DEFAULT_TIMEZONE, locale: "en-GB" });
  return parsed.isValid ? parsed : null;
}

function toLondonDateTime(input: Date | string): DateTime {
  return input instanceof Date
    ? DateTime.fromJSDate(input, { zone: DEFAULT_TIMEZONE })
    : DateTime.fromISO(input, { zone: DEFAULT_TIMEZONE });
}

/**
 * Format an instant as a UK date, "06/09/2026", on the Europe/London calendar.
 *
 * Use this instead of `toLocaleDateString()` in anything that renders on the
 * server. There the runtime is UTC and en-US ("9/6/2026") while the browser is
 * usually en-GB and London time, so a bare call makes the server HTML and the
 * browser render disagree and React throws the server HTML away (error #418).
 * Explicit tokens and zone give the same string in every runtime.
 *
 * Returns "" for input that is not a valid date.
 */
export function formatUkDate(input: Date | string): string {
  const dt = toLondonDateTime(input);
  return dt.isValid ? dt.toFormat("dd/MM/yyyy") : "";
}

/**
 * Format an instant as a long UK date, "10 October 2026", on the
 * Europe/London calendar (a late-evening UTC instant in summer lands on the
 * next London day). Same string on the server and in the browser. Returns ""
 * for input that is not a valid date.
 */
export function formatUkLongDate(input: Date | string): string {
  const dt = toLondonDateTime(input).setLocale("en-GB");
  return dt.isValid ? dt.toFormat("d LLLL yyyy") : "";
}

/**
 * The ISO calendar date ("2026-09-28") for a long UK date written the way
 * formatUkLongDate writes it ("28 September 2026"), read on the
 * Europe/London calendar. Returns null for text that is not such a date.
 */
export function ukLongDateToIso(input: string): string | null {
  const dt = DateTime.fromFormat(input.trim(), "d LLLL yyyy", { zone: DEFAULT_TIMEZONE, locale: "en-GB" });
  return dt.isValid ? dt.toISODate() : null;
}

/**
 * Format an instant as a UK date and time, "06/09/2026, 14:30:15", in
 * Europe/London time: the layout en-GB `toLocaleString()` gives in a UK
 * browser, but identical on the server. Returns "" for an invalid date.
 */
export function formatUkDateTime(input: Date | string): string {
  const dt = toLondonDateTime(input);
  return dt.isValid ? dt.toFormat("dd/MM/yyyy, HH:mm:ss") : "";
}

/**
 * "Fri 25 Dec, 11:00" on the Europe/London calendar, with the year only when it
 * is not this year. Returns "" for an invalid date.
 */
export function formatUkShortDateTime(input: Date | string): string {
  const dt = toLondonDateTime(input).setLocale("en-GB");
  if (!dt.isValid) return "";
  return `${formatUkShortDate(input)}, ${dt.toFormat("HH:mm")}`;
}

/** The same without the time: "Fri 25 Dec". */
export function formatUkShortDate(input: Date | string): string {
  const dt = toLondonDateTime(input).setLocale("en-GB");
  if (!dt.isValid) return "";
  const thisYear = dt.year === DateTime.now().setZone(DEFAULT_TIMEZONE).year;
  return dt.toFormat(thisYear ? "ccc d LLL" : "ccc d LLL yyyy");
}

/**
 * "Friday 5 January 2027, 18:00" on the Europe/London calendar: the form for
 * the page about one thing. Lists use formatUkShortDateTime. A DateTime keeps
 * the zone it is already in (the brand's). Returns "" for an invalid date.
 */
export function formatUkLongDateTime(input: DateTime | Date | string): string {
  const dt = (DateTime.isDateTime(input) ? input : toLondonDateTime(input)).setLocale("en-GB");
  return dt.isValid ? dt.toFormat("cccc d LLLL yyyy, HH:mm") : "";
}
