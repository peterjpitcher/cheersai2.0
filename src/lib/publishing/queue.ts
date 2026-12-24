/**
 * Publish job queue operations (PUB-03).
 * Creates publish_jobs rows matching the actual schema and generates
 * idempotency keys to prevent duplicate publishes.
 */

import { createServiceSupabaseClient } from '@/lib/supabase/service';
import type { MetaPlatform } from '@/types/content';

const SUPPORTED_PUBLISH_PLATFORMS = new Set<string>(['facebook', 'instagram']);

interface EnqueuePublishJobOptions {
  contentItemId: string;
  accountId: string;
  platform: MetaPlatform;
  scheduledAt: Date;
  placement?: 'feed' | 'story';
  variantId?: string | null;
}

/**
 * Insert a publish job into the queue, ready for the publish-queue edge
 * function once next_attempt_at arrives.
 * The idempotency key is contentItemId + platform + scheduledAt, to prevent
 * duplicate jobs for the same content/platform/time combination.
 */
export async function enqueuePublishJob({
  contentItemId,
  accountId,
  platform,
  scheduledAt,
  placement = 'feed',
  variantId,
}: EnqueuePublishJobOptions): Promise<string> {
  assertSupportedPublishPlatform(platform);

  const supabase = createServiceSupabaseClient();

  const idempotencyKey = `${contentItemId}:${platform}:${scheduledAt.toISOString()}`;
  const resolvedVariantId = await resolveVariantId({
    supabase,
    contentItemId,
    variantId,
  });

  const { data, error } = await supabase
    .from('publish_jobs')
    .insert({
      account_id: accountId,
      content_item_id: contentItemId,
      idempotency_key: idempotencyKey,
      next_attempt_at: scheduledAt.toISOString(),
      status: 'queued',
      placement,
      variant_id: resolvedVariantId,
    })
    .select('id')
    .single();

  if (error) return liveJobOrThrow(supabase, error, { accountId, contentItemId, placement });
  return data.id as string;
}

/**
 * The sender creates missing jobs itself, and a post has only one live job
 * (publish_jobs_one_live_per_post). When it got there first, that job is ours.
 */
async function liveJobOrThrow(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  insertError: { code?: string; message: string },
  { accountId, contentItemId, placement }: { accountId: string; contentItemId: string; placement: 'feed' | 'story' },
): Promise<string> {
  if (insertError.code !== '23505') throw insertError;
  const { data, error } = await supabase
    .from('publish_jobs')
    .select('id')
    .eq('account_id', accountId)
    .eq('content_item_id', contentItemId)
    .eq('placement', placement)
    .in('status', ['queued', 'in_progress', 'held', 'uncertain'])
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) throw insertError;
  return data.id as string;
}

function assertSupportedPublishPlatform(platform: MetaPlatform): void {
  if (!SUPPORTED_PUBLISH_PLATFORMS.has(platform)) {
    throw new Error(`Unsupported publishing platform: ${platform}`);
  }
}

async function resolveVariantId({
  supabase,
  contentItemId,
  variantId,
}: {
  supabase: ReturnType<typeof createServiceSupabaseClient>;
  contentItemId: string;
  variantId?: string | null;
}): Promise<string> {
  if (variantId) return variantId;

  const { data, error } = await supabase
    .from('content_variants')
    .select('id')
    .eq('content_item_id', contentItemId)
    .maybeSingle();

  if (error) throw error;
  if (!data?.id) {
    throw new Error(`Publish job cannot be created because content item ${contentItemId} has no content variant.`);
  }

  return data.id as string;
}

export interface EnqueueAndDispatchResult {
  jobId: string;
}

/**
 * Queue a post to be sent. All production code that wants to publish should
 * call this, not enqueuePublishJob() directly. The publish-scheduler cron
 * invokes the publish-queue function every minute, which sends the job once it
 * is due, immediate posts included.
 */
export async function enqueueAndDispatch(
  options: EnqueuePublishJobOptions,
): Promise<EnqueueAndDispatchResult> {
  return { jobId: await enqueuePublishJob(options) };
}
