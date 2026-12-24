/**
 * Every few minutes: tells owners about posts that did not go out and
 * connections that need reconnecting, clears notices for problems that have
 * gone, and tells the operator about a brand that keeps failing.
 */

import { NextResponse } from "next/server";

import { tellOwnersOfBrokenConnections } from "@/lib/notifications/connection-alerts";
import { alertRepeatedPublishFailures } from "@/lib/notifications/operator-alerts";
import { tellOwnersOfFailures } from "@/lib/notifications/post-failures";
import { clearResolvedNotices } from "@/lib/notifications/resolve";
import { tryCreateServiceSupabaseClient } from "@/lib/supabase/service";
import { verifyCronAuth } from "@/lib/security/cron-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const service = tryCreateServiceSupabaseClient();
  if (!service) {
    return NextResponse.json({ error: "Supabase service role is not configured" }, { status: 500 });
  }

  // Each part runs even when another fails; any failure fails the run, so it shows in Vercel.
  let failed = false;
  const part = async <T>(name: string, run: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await run();
    } catch (err) {
      failed = true;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[notify-failures] ${name} failed:`, message);
      return { error: message };
    }
  };

  const posts = await part("Post failures", () => tellOwnersOfFailures(service));
  const connections = await part("Connections", () => tellOwnersOfBrokenConnections(service));
  const notices = await part("Clearing notices", () => clearResolvedNotices(service));
  const operatorAlert = await part("Operator alert", () => alertRepeatedPublishFailures(service));
  for (const summary of [posts, connections]) {
    if ("errors" in summary && summary.errors > 0) failed = true;
  }
  return NextResponse.json({ ...posts, connections, notices, operatorAlert }, { status: failed ? 500 : 200 });
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
