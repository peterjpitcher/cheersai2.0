/**
 * LinkedIn and Pinterest sender cron. Runs every minute, entirely apart from
 * publish-scheduler, so a problem here can never delay Facebook or Instagram.
 * With no brand switched on and no jobs it does almost nothing and calls
 * nothing outside the database.
 */

import { NextResponse } from 'next/server';

import { createLogger } from '@/lib/logging';
import { defaultPlatformSendDeps } from '@/lib/platform-send/deps';
import { runPlatformSendCron } from '@/lib/platform-send/run';
import { verifyCronAuth } from '@/lib/security/cron-auth';

export const dynamic = 'force-dynamic';
/** The run stops starting new work after 50 seconds (RUN_BUDGET_MS). */
export const maxDuration = 60;

const logger = createLogger('platform-send');

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  try {
    const deps = await defaultPlatformSendDeps();
    const summary = await runPlatformSendCron(deps);
    // Counts only: no token, signed URL or post text.
    if (summary.brands > 0) logger.info('Platform send run', { ...summary });
    const failed = summary.stepFailures > 0 || summary.send.errors > 0;
    return NextResponse.json(summary, { status: failed ? 500 : 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Platform send run failed', new Error(message));
    return NextResponse.json({ error: 'Platform send run failed' }, { status: 500 });
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
