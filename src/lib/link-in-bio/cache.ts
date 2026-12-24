/**
 * The saved parts of a public page (profile, tiles, pictures) are kept between
 * visits under one tag per brand. Every save that can change them calls
 * expireLinkPage().
 */

import { revalidateTag } from 'next/cache';

import { createLogger } from '@/lib/logging';

const logger = createLogger('link-in-bio');

export function linkPageTag(accountId: string): string {
  return `link-page:${accountId}`;
}

/**
 * Never throws: the save has already happened. If this fails the saved parts
 * are at most an hour old, and whether the page is published is never cached.
 */
export function expireLinkPage(accountId: string): void {
  try {
    // Expire at once, so the next visitor does not get the old copy.
    revalidateTag(linkPageTag(accountId), { expire: 0 });
  } catch (error) {
    logger.error('could not expire the saved public page', error instanceof Error ? error : undefined, { accountId });
  }
}
