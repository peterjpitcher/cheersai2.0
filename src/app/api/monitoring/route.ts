// /api/monitoring: passes a browser's error report on to Sentry, so that the browser talks only to this
// app and the content security policy stays as it is. No sign-in: a page that failed to load has errors
// too. It reads and changes nothing of ours, sends only to our own Sentry project, and is held to a size
// and a rate. It has no database or network dependency of its own.
import { handleTunnelRequest } from "@sentry/nextjs";
import { clientIp } from "@/lib/client-ip";
import { createAddressLimiter } from "@/lib/sentry/address-limiter";
import { getSentrySettings } from "@/lib/sentry/settings";

export const dynamic = "force-dynamic";

/** Far more than one report, which is a few kilobytes. */
const MOST_BYTES = 200_000;
const reports = createAddressLimiter({ limit: 60, windowMs: 60_000 });

const answer = (status: number, headers: Record<string, string> = {}): Response =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } });

export async function POST(request: Request): Promise<Response> {
  const { enabled, dsn } = getSentrySettings();
  if (!enabled || !dsn) return answer(204);
  if (!reports.allow(clientIp(request.headers))) return answer(429, { "Retry-After": "60" });
  if (Number(request.headers.get("content-length") ?? 0) > MOST_BYTES) return answer(413);
  try {
    const body = await request.arrayBuffer();
    if (body.byteLength === 0) return answer(400);
    if (body.byteLength > MOST_BYTES) return answer(413);
    // A request of our own: no cookie, internet address or page address goes with it.
    const sent = await handleTunnelRequest(
      new Request(request.url, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope", "Content-Length": String(body.byteLength) },
        body,
      }),
      { allowedDsns: [dsn] },
    );
    return answer(sent.status);
  } catch {
    return answer(502);
  }
}
