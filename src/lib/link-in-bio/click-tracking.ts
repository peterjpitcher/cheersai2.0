'use server';

/**
 * Server action for click tracking on public link-in-bio pages. Page views are
 * counted by the page itself, so no action for them is exposed.
 * The rules (validation, limit, ownership) live in ./tracking.
 * No third-party tracking scripts on the public page (LIB-05, D-09).
 */

import { headers } from 'next/headers';

import { clientIpFromHeaders } from '@/lib/auth/rate-limit';

import { recordTileClick } from './tracking';

/** The visitor's address; 'unknown' if the request cannot be read, so the action never throws. */
async function visitorIp(): Promise<string> {
  try {
    return clientIpFromHeaders(await headers());
  } catch {
    return 'unknown';
  }
}

export async function trackTileClick(
  slug: string,
  tileId: string,
  referrer: string | null,
): Promise<void> {
  await recordTileClick({ slug, tileId, referrer, ip: await visitorIp() });
}
