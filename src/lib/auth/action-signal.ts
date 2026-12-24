/**
 * Names shared by the server and the browser for two things the app has to say
 * whatever an action's caller does with its result: the page is out of date
 * because the brand was switched, and the brand is on hold.
 *
 * The browser sends the brand on the screen in BRAND_HEADER with every action.
 * The server answers with a short-lived cookie, which the browser reads and
 * clears straight after the response (src/components/providers/brand-guard.tsx).
 * A thrown message is hidden in production, so a cookie carries the news.
 */

/** Request header: the brand the page was showing. */
export const BRAND_HEADER = 'x-cheers-brand';

/** Sent instead of a brand once a tab is known to be out of date, so it can never match. */
export const STALE_BRAND = 'stale';

/** Response cookie: holds the brand a refused request sent. */
export const STALE_BRAND_COOKIE = 'cheers_brand_stale';

/** Response cookie: holds the state of a brand that was refused for billing. */
export const HELD_COOKIE = 'cheers_brand_held';

export const BRAND_SWITCHED_MESSAGE =
  'You have switched brand since this page loaded, so nothing was changed. Reload the page and try again.';
