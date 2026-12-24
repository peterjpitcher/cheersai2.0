/**
 * Addresses for the resized pictures served by /api/link-page/image. A picture
 * is named by where it sits on a page, never by a storage path or web address,
 * and the version changes whenever the picture behind it does.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '@/env';
import { createLogger } from '@/lib/logging';
import { checkArtworkUrl } from '@/lib/management-app/artwork-fetch';

const logger = createLogger('link-in-bio');

export const PICTURE_WIDTHS = [200, 400, 720, 1200] as const;
export type PictureWidth = (typeof PICTURE_WIDTHS)[number];

export const PICTURE_PATH = '/api/link-page/image';

/** Where a picture's bytes come from: the brand's own storage, or a web address. */
export type PictureSource = { path: string } | { url: string };

function mac(slug: string, slot: string, content: string): string {
  // Its own key, derived from the vault key. Without one (a local build with no
  // secrets) addresses still work; they are just not protected from guessing.
  const key = createHmac('sha256', env.server.TOKEN_VAULT_KEY ?? '').update('cheersai/link-page-picture/v1').digest();
  return createHmac('sha256', key).update(`${slug}\n${slot}\n${content}`).digest('hex').slice(0, 16);
}

/**
 * Changes whenever the picture does. The second half is signed, so a made-up
 * version is refused before anything is looked up.
 */
export function pictureVersion(slug: string, slot: string, source: PictureSource): string {
  const value = 'path' in source ? source.path : source.url;
  const content = createHash('sha256').update(value).digest('hex').slice(0, 16);
  return `${content}${mac(slug, slot, content)}`;
}

/** Whether this server issued that version for that place on that page. */
export function isIssuedVersion(slug: string, slot: string, version: string): boolean {
  if (!/^[0-9a-f]{32}$/.test(version)) return false;
  return timingSafeEqual(Buffer.from(version.slice(16)), Buffer.from(mac(slug, slot, version.slice(0, 16))));
}

/** The one spelling of a picture's query: the route accepts no other. */
export function pictureQuery(slug: string, slot: string, width: PictureWidth, version: string): string {
  return new URLSearchParams({ page: slug, pic: slot, w: String(width), v: version }).toString();
}

/**
 * The resized address for a picture. A web address this server is not allowed
 * to fetch is shown as it is, so the page never loses a picture.
 */
export function pictureUrl(slug: string, slot: string, source: PictureSource, width: PictureWidth): string {
  if ('url' in source) {
    const checked = checkArtworkUrl(source.url);
    if (!checked.ok) {
      // Shown at full size, which makes the page heavy, so say why.
      logger.warn('public page picture is not resized', { slug, slot, reason: checked.reason, host: URL.canParse(source.url) ? new URL(source.url).host : null });
      return source.url;
    }
  }
  return `${PICTURE_PATH}?${pictureQuery(slug, slot, width, pictureVersion(slug, slot, source))}`;
}
