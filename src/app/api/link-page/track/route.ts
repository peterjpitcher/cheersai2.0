/**
 * Counts one view or one tap on a public link-in-bio page. Visitors are
 * anonymous: every value is checked, known robots are ignored, each address is
 * limited, and the answer never waits for the count.
 */

import { NextResponse, after } from 'next/server';
import { z } from 'zod';

import { clientIpFromHeaders } from '@/lib/auth/rate-limit';
import { TAP_KINDS } from '@/lib/link-in-bio/actions';
import { recordPageView, recordTap } from '@/lib/link-in-bio/tracking';

export const runtime = 'nodejs';

const MAX_BODY_LENGTH = 2000;
// Crawlers, link previews and automated browsers. Instagram's and Facebook's
// own in-app browsers are real visitors and do not match.
const ROBOTS = /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|whatsapp\/|headless|lighthouse|pingdom|uptime|curl\/|wget\/|python-|node-fetch/i;

const base = { slug: z.string().max(64), referrer: z.string().max(500).optional() };
const payload = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('view') }),
  z.object({ ...base, type: z.literal('tap'), kind: z.enum(TAP_KINDS), id: z.string().max(80).optional() }),
]);

function answer(status: number): NextResponse {
  return new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request): Promise<NextResponse> {
  const userAgent = request.headers.get('user-agent') ?? '';
  if (!userAgent || ROBOTS.test(userAgent)) return answer(204);

  // sendBeacon sends plain text, so the body is parsed here.
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_LENGTH) return answer(413);
    body = JSON.parse(text);
  } catch {
    return answer(400);
  }
  const parsed = payload.safeParse(body);
  if (!parsed.success) return answer(400);

  // Read here: the request headers are not available inside after().
  const ip = clientIpFromHeaders(request.headers);
  const data = parsed.data;
  const referrer = data.referrer ?? null;
  after(() =>
    data.type === 'view'
      ? recordPageView({ slug: data.slug, referrer, ip })
      : recordTap({ slug: data.slug, kind: data.kind, id: data.id, referrer, ip }),
  );
  return answer(204);
}
