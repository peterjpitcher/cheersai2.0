/**
 * What every call to LinkedIn's versioned API shares: the host, the headers and
 * the timeout. Server only. Endpoints follow the Community Management pages
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Pieces 3 and 4).
 */

export const LINKEDIN_API_BASE = 'https://api.linkedin.com/rest';

/**
 * The Linkedin-Version header, as YYYYMM. LinkedIn releases one a month and
 * supports each for at least a year; a retired version answers 426. 202611 is
 * supported until 16 November 2027: move this on before then (dates at
 * https://learn.microsoft.com/en-us/linkedin/marketing/integrations/migrations).
 */
export const LINKEDIN_API_VERSION = '202611';

/** Bounds a single call when the caller gives no signal of its own. */
export const LINKEDIN_HTTP_TIMEOUT_MS = 10_000;

/** Headers for a versioned API call. The token is never logged. */
export function linkedInHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Linkedin-Version': LINKEDIN_API_VERSION,
    'X-Restli-Protocol-Version': '2.0.0',
  };
}
