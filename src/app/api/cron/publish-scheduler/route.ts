/**
 * Publish scheduler cron (04-02).
 * Runs every minute. Promotes publish_jobs from 'scheduled' to 'queued'
 * when their scheduled_at time has arrived, then dispatches each to QStash.
 */

import { NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { transitionStatus } from '@/lib/publishing/state-machine';
import { dispatchToQStash } from '@/lib/publishing/dispatch';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createLogger } from '@/lib/logging';
import { recordPublishQueueVersion } from '@/lib/notifications/publish-queue-watch';
import { PUBLISH_QUEUE_VERSION } from '../../../../../supabase/functions/publish-queue/version';

export const dynamic = 'force-dynamic';
/** Longer than the function gateway's own 150 second limit, so its answer is always seen. */
export const maxDuration = 180;

const logger = createLogger('publish-scheduler');

interface ScheduledJobRow {
  id: string;
  content_item_id: string;
  idempotency_key: string;
}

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

async function isLegacyBridgeQueue(db: ReturnType<typeof createServiceSupabaseClient>): Promise<boolean> {
  const { error } = await db
    .from('publish_jobs')
    .select('platform')
    .limit(0);

  if (!error) return false;
  if (error.code === '42703' || /column .*platform.* does not exist/i.test(error.message)) {
    return true;
  }
  throw error;
}

async function invokeLegacyPublishQueue(db: ReturnType<typeof createServiceSupabaseClient>): Promise<NextResponse> {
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

  const db = createServiceSupabaseClient();

  try {
    if (await isLegacyBridgeQueue(db)) {
      return invokeLegacyPublishQueue(db);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Failed to inspect publish_jobs schema', error instanceof Error ? error : new Error(message));
    return NextResponse.json({ error: 'Schema inspection failed', message }, { status: 500 });
  }

  // Query jobs that are scheduled and whose scheduled_at has arrived
  const { data: jobs, error: queryError } = await db
    .from('publish_jobs')
    .select('id, content_item_id, idempotency_key')
    .eq('status', 'scheduled')
    .lte('scheduled_at', new Date().toISOString())
    .returns<ScheduledJobRow[]>();

  if (queryError) {
    logger.error('Failed to query scheduled jobs', new Error(queryError.message));
    return NextResponse.json({ error: 'Query failed', message: queryError.message }, { status: 500 });
  }

  if (!jobs || jobs.length === 0) {
    logger.info('No scheduled jobs to promote');
    return NextResponse.json({ promoted: 0 });
  }

  let promoted = 0;

  for (const job of jobs) {
    try {
      // Transition publish_jobs: scheduled -> queued
      await transitionStatus(db, 'publish_jobs', job.id, 'scheduled', 'queued');

      // Transition content_items: scheduled -> queued
      await transitionStatus(db, 'content_items', job.content_item_id, 'scheduled', 'queued');

      // Dispatch to QStash — if this fails, revert statuses
      try {
        await dispatchToQStash({
          jobId: job.id,
          deduplicationId: job.idempotency_key,
        });

        promoted++;
        logger.info('Promoted scheduled job', { jobId: job.id, contentItemId: job.content_item_id });
      } catch (dispatchErr) {
        // QStash dispatch failed — revert to scheduled so next cron run retries.
        // Use direct DB updates because queued → scheduled is not a valid state-machine transition.
        await db.from('publish_jobs')
          .update({ status: 'scheduled', updated_at: new Date().toISOString() })
          .eq('id', job.id);
        await db.from('content_items')
          .update({ status: 'scheduled', updated_at: new Date().toISOString() })
          .eq('id', job.content_item_id);

        logger.error(
          'QStash dispatch failed, reverted to scheduled',
          dispatchErr instanceof Error ? dispatchErr : new Error(String(dispatchErr)),
          { jobId: job.id },
        );
      }
    } catch (err) {
      // Isolate per-job errors so one failure doesn't abort the batch
      logger.error(
        'Failed to promote job',
        err instanceof Error ? err : new Error(String(err)),
        { jobId: job.id },
      );
    }
  }

  logger.info('Scheduler run complete', { promoted, total: jobs.length });
  return NextResponse.json({ promoted });
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
