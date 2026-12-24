/**
 * Publish scheduler cron.
 * Runs every minute and invokes the publish-queue edge function, which claims
 * the due publish_jobs and sends them to Facebook and Instagram.
 */

import { NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createLogger } from '@/lib/logging';
import { recordPublishQueueVersion } from '@/lib/notifications/publish-queue-watch';
import { PUBLISH_QUEUE_VERSION } from '../../../../../supabase/functions/publish-queue/version';

export const dynamic = 'force-dynamic';
/** Longer than the function gateway's own 150 second limit, so its answer is always seen. */
export const maxDuration = 180;

const logger = createLogger('publish-scheduler');

/**
 * The function is deployed apart from the app, so each run records which
 * version answered and warns when it is not the one this build was made with.
 */
async function logFunctionVersion(
  db: ReturnType<typeof createServiceSupabaseClient>,
  version: unknown,
): Promise<void> {
  const running = typeof version === 'string' ? version : 'not reported';
  // Kept for the watch, which emails once a mismatch has lasted. Never fails the run.
  try {
    await recordPublishQueueVersion(db, running, PUBLISH_QUEUE_VERSION);
  } catch (error) {
    logger.error('Could not record the publish-queue version', error instanceof Error ? error : new Error(String(error)));
  }
  if (running === PUBLISH_QUEUE_VERSION) {
    logger.info('Publish queue run', { version: running });
    return;
  }
  logger.warn('publish-queue is not running the version this app expects', {
    running,
    expected: PUBLISH_QUEUE_VERSION,
  });
}

async function invokePublishQueue(db: ReturnType<typeof createServiceSupabaseClient>): Promise<NextResponse> {
  const { data, error } = await db.functions.invoke('publish-queue', {
    body: { source: 'vercel-publish-scheduler' },
  });

  if (error) {
    logger.error('Legacy publish queue invocation failed', new Error(error.message));
    return NextResponse.json({ error: 'Legacy publish queue failed', message: error.message }, { status: 500 });
  }

  const result: Record<string, unknown> = typeof data === 'object' && data ? data : {};
  await logFunctionVersion(db, result.version);
  const body = { legacyBridge: true, ...result };

  // A 2xx answer can still carry a failure, so anything but a clean `ok` fails the cron run.
  if (result.ok !== true || result.error) {
    logger.error('Legacy publish queue reported a failure', new Error('publish-queue run failed'), {
      error: result.error,
      warnings: result.warnings,
    });
    return NextResponse.json(body, { status: 500 });
  }

  return NextResponse.json(body);
}

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  return invokePublishQueue(createServiceSupabaseClient());
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
