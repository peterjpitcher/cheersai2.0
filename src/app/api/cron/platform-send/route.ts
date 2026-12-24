/**
 * LinkedIn and Pinterest sender cron. Runs every minute, entirely apart from
 * publish-scheduler, so a problem here can never delay Facebook or Instagram.
 * With no brand switched on and no jobs it does almost nothing and calls
 * nothing outside the database.
 *
 * It also watches the Facebook and Instagram sender (heartbeat and version), because it runs
 * every minute and does not depend on that sender's cron.
 */

import { NextResponse } from 'next/server';

import { createLogger } from '@/lib/logging';
import { watchPublishQueueHeartbeat, watchPublishQueueVersion } from '@/lib/notifications/publish-queue-watch';
import { defaultPlatformSendDeps } from '@/lib/platform-send/deps';
import { runPlatformSendCron } from '@/lib/platform-send/run';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

export const dynamic = 'force-dynamic';
/** The run stops starting new work after 50 seconds (RUN_BUDGET_MS). */
export const maxDuration = 60;

const logger = createLogger('platform-send');

/** Never throws: a problem with the watch must not stop the sends. */
async function watchPublishQueue(): Promise<string> {
  try {
    const service = createServiceSupabaseClient();
    const heartbeat = await watchPublishQueueHeartbeat(service);
    const version = await watchPublishQueueVersion(service);
    return heartbeat === 'healthy' ? version : heartbeat;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Publish queue watch failed', new Error(message));
    return 'failed';
  }
}

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const watch = watchPublishQueue();
  try {
    const deps = await defaultPlatformSendDeps();
    const summary = await runPlatformSendCron(deps);
    // Counts only: no token, signed URL or post text.
    if (summary.brands > 0) logger.info('Platform send run', { ...summary });
    const publishQueueWatch = await watch;
    const failed = summary.stepFailures > 0 || summary.send.errors > 0 || publishQueueWatch === 'failed';
    return NextResponse.json({ ...summary, publishQueueWatch }, { status: failed ? 500 : 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Platform send run failed', new Error(message));
    await watch;
    return NextResponse.json({ error: 'Platform send run failed' }, { status: 500 });
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
