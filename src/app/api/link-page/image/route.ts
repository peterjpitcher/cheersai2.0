/**
 * Resized copies of the pictures on a published link-in-bio page.
 *
 * A picture is asked for by the page and the place it sits on it, never by a
 * path or web address, so only pictures a published page really uses can be
 * had. The version in the address changes with the picture, so a browser can
 * keep it for a year; the shared cache keeps it a day, so a picture does not
 * long outlive its page. Each picture has one spelling of its address.
 */

import { NextResponse } from 'next/server';
import sharp from 'sharp';

import { clientIpFromHeaders, consumeAuthRateLimit } from '@/lib/auth/rate-limit';
import { MEDIA_BUCKET } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { findPictureSource } from '@/lib/link-in-bio/public';
import {
  PICTURE_WIDTHS,
  isIssuedVersion,
  pictureQuery,
  pictureVersion,
  type PictureSource,
} from '@/lib/link-in-bio/pictures';
import { slugSchema } from '@/lib/link-in-bio/validation';
import { ARTWORK_MAX_BYTES, fetchArtworkFile } from '@/lib/management-app/artwork-fetch';
import { tryCreateServiceSupabaseClient } from '@/lib/supabase/service';

export const runtime = 'nodejs';

const MAX_INPUT_PIXELS = 40_000_000;
const SHARE_WIDTH = 1200;
const CACHE = 'public, max-age=31536000, s-maxage=86400, stale-while-revalidate=86400, immutable';
const SLOT = /^(logo|hero|(tile|campaign|event)-[A-Za-z0-9_-]{1,80})$/;

const logger = createLogger('link-in-bio');

function refuse(status: number): NextResponse {
  return new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBytes(source: PictureSource): Promise<Uint8Array> {
  if ('url' in source) return (await fetchArtworkFile(source.url)).bytes;

  const supabase = tryCreateServiceSupabaseClient();
  if (!supabase) throw new Error('Supabase service credentials are not configured');
  const { data, error } = await supabase.storage.from(MEDIA_BUCKET).download(source.path);
  if (error || !data) throw new Error(`picture download failed: ${error?.message ?? 'no data'}`);
  if (data.size > ARTWORK_MAX_BYTES) throw new Error('picture is too large to resize');
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Only work that misses the shared cache gets here. The ceiling is high, since
 * many phones can share one mobile address, and a limiter that cannot answer
 * never costs a visitor their pictures.
 */
async function overTheLimit(request: Request): Promise<boolean> {
  try {
    const ip = clientIpFromHeaders(request.headers);
    // With no address, every such visitor would share one count.
    if (ip === 'unknown') return false;
    return (await consumeAuthRateLimit('link_in_bio_picture', { email: '', ip })).status === 'limited';
  } catch (error) {
    logger.warn('picture limit could not be checked', { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const slug = url.searchParams.get('page') ?? '';
  const slot = url.searchParams.get('pic') ?? '';
  const version = url.searchParams.get('v') ?? '';
  const width = PICTURE_WIDTHS.find((allowed) => String(allowed) === url.searchParams.get('w'));
  if (!width || !SLOT.test(slot) || !slugSchema.safeParse(slug).success) return refuse(400);
  // Another spelling would be a new cache entry, and a new resize, for the same picture.
  if (url.search !== `?${pictureQuery(slug, slot, width, version)}`) return refuse(400);
  if (!isIssuedVersion(slug, slot, version)) return refuse(404);
  if (await overTheLimit(request)) return refuse(429);

  try {
    const source = await findPictureSource(slug, slot);
    if (!source || pictureVersion(slug, slot, source) !== version) return refuse(404);

    const image = sharp(await readBytes(source), { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true });

    // Link previews are the one reader that may not take WebP.
    let format: 'webp' | 'jpeg' | 'png' = 'webp';
    if (width === SHARE_WIDTH) {
      format = (await image.metadata()).hasAlpha ? 'png' : 'jpeg';
    }
    const output = await image.toFormat(format, { quality: 72 }).toBuffer();

    return new NextResponse(new Uint8Array(output), {
      status: 200,
      headers: { 'Content-Type': `image/${format}`, 'Cache-Control': CACHE },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
    logger.error('public page picture could not be made', error instanceof Error ? error : undefined, { slug, slot, error: message });
    return refuse(502);
  }
}
