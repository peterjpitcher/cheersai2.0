'use server';

import { revalidatePath } from 'next/cache';
import { DateTime } from 'luxon';
import { z } from 'zod';

import { requireAuthContext } from '@/lib/auth/server';
import { requireEntitledContext } from '@/lib/billing/entitlement-server';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { isBlockedPlatform, isMetaPlatform, type Platform } from '@/lib/platforms/registry';
import { getPublishReadinessIssues } from '@/lib/publishing/preflight';

import {
  UNCONFIRMED_ERROR_CODE,
  UNCONFIRMED_LEFT_ERROR_CODE,
  UNCONFIRMED_LEFT_MESSAGE,
} from '../../../supabase/functions/_shared/publish-unconfirmed';

/**
 * The owner's answer to "Did this post go out?", asked when Meta may or may not
 * have the post. Every write is conditional on the question still being open,
 * so answering twice can never send twice.
 */

const inputSchema = z.object({
  contentId: z.string().uuid(),
  answer: z.enum(['yes', 'send', 'leave']),
});

export type UnconfirmedAnswer = z.infer<typeof inputSchema>['answer'];

const TRY_AGAIN = 'That did not save. Please try again.';
const ALREADY_ANSWERED = 'This has already been answered. Reload the page to see where the post is.';

const logger = createLogger('publish-unconfirmed');

interface ContentRow {
  id: string;
  platform: Platform;
  placement: 'feed' | 'story' | null;
  status: string;
  scheduled_for: string | null;
}

/** The platform's own id and time for the post, kept when only saving the result failed. */
function acceptedSend(providerResponse: unknown): { externalId: string; publishedAt?: string } | null {
  const send = (providerResponse as { send?: { externalId?: unknown; publishedAt?: string } } | null)?.send;
  return typeof send?.externalId === 'string' && send.externalId
    ? { externalId: send.externalId, publishedAt: send.publishedAt }
    : null;
}

export async function answerUnconfirmedSend(input: unknown): Promise<{ success?: boolean; error?: string }> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: 'That answer was not understood.' };
  const { contentId, answer } = parsed.data;

  // Sending needs the same permission as any other send.
  const context = answer === 'send' ? await requireEntitledContext('publish') : await requireAuthContext();
  const { supabase, accountId, features } = context;

  const { data: content, error: contentError } = await supabase
    .from('content_items')
    .select('id, platform, placement, status, scheduled_for')
    .eq('id', contentId)
    .eq('account_id', accountId)
    .is('deleted_at', null)
    .maybeSingle<ContentRow>();
  if (contentError) return { error: TRY_AGAIN };
  if (!content) return { error: 'That post could not be found.' };
  if (content.status !== 'publishing') return { error: ALREADY_ANSWERED };

  const { data: jobs, error: jobError } = await supabase
    .from('publish_jobs')
    .select('id, status, provider_response')
    .eq('content_item_id', contentId)
    .eq('account_id', accountId)
    .eq('error_code', UNCONFIRMED_ERROR_CODE)
    .in('status', ['uncertain', 'failed'])
    .limit(1)
    .returns<Array<{ id: string; status: string; provider_response: unknown }>>();
  if (jobError) return { error: TRY_AGAIN };
  const job = jobs?.[0];
  if (!job) return { error: ALREADY_ANSWERED };

  // With the platform's own id the post is out: "leave" would let it be offered for sending again.
  const accepted = acceptedSend(job.provider_response);
  if (accepted && answer !== 'yes') {
    const name = content.platform === 'instagram' ? 'Instagram' : 'Facebook';
    return { error: `${name} accepted this post, so it will not be sent again.` };
  }

  if (answer === 'send') {
    const platform = content.platform;
    if (!isMetaPlatform(platform) || isBlockedPlatform(platform, features)) {
      return { error: 'This post cannot be sent.' };
    }
    try {
      const issues = await getPublishReadinessIssues({
        supabase,
        accountId,
        contentId,
        platform,
        placement: content.placement ?? 'feed',
        // Approved before it was first sent: a claim in it was the owner's choice.
        alreadyApproved: true,
      });
      if (issues.length) return { error: issues.map((issue) => issue.message).join(' ') };
    } catch (error) {
      logger.error('Readiness check failed', error instanceof Error ? error : new Error(String(error)), { contentId });
      return { error: 'We could not check this post is ready to send. Please try again.' };
    }
  }

  const nowIso = DateTime.now().setZone(DEFAULT_TIMEZONE).toUTC().toISO();
  const nextStatus = { yes: 'posted', send: 'queued', leave: 'failed' }[answer];

  // The post's own writes happen only while it is still waiting for an answer.
  const writePost = (fields: Record<string, unknown>) =>
    supabase
      .from('content_items')
      .update({ ...fields, updated_at: nowIso })
      .eq('id', contentId)
      .eq('account_id', accountId)
      .eq('status', 'publishing')
      .is('deleted_at', null);

  // A story is judged late against this time, so it moves before the job can run.
  if (answer === 'send') {
    const { error: timeError } = await writePost({ scheduled_for: nowIso });
    if (timeError) return { error: TRY_AGAIN };
  }

  const cleared = { error_code: null, error_message: null, last_error: null };
  const jobFields = {
    yes: { ...cleared, status: 'succeeded', next_attempt_at: null, ...(accepted ? { provider_response: accepted } : {}) },
    send: { ...cleared, status: 'queued', next_attempt_at: nowIso, attempt: 0, provider_response: null, resolved_at: null },
    leave: {
      status: 'failed',
      error_code: UNCONFIRMED_LEFT_ERROR_CODE,
      error_message: UNCONFIRMED_LEFT_MESSAGE,
      last_error: UNCONFIRMED_LEFT_MESSAGE,
      resolved_at: nowIso,
    },
  }[answer];

  // The job first, and only while the question is open: of two answers given
  // at once, one gets the row and the other stops here.
  const { data: updated, error: updateError } = await supabase
    .from('publish_jobs')
    .update({ ...jobFields, updated_at: nowIso })
    .eq('id', job.id)
    .eq('account_id', accountId)
    .eq('status', job.status)
    .eq('error_code', UNCONFIRMED_ERROR_CODE)
    .select('id');
  if (updateError) return { error: TRY_AGAIN };
  if (!updated?.length) return { error: ALREADY_ANSWERED };

  // The answer is recorded. If this write is lost, the sender finishes it: it
  // sends a queued job, and settles a post whose job has ended.
  const { error: moveError } = await writePost({ status: nextStatus });
  if (moveError) {
    logger.error('Could not move an answered post on', new Error(moveError.message), { contentId });
  }

  const { error: noticeError } = await supabase
    .from('notifications')
    .update({ read_at: nowIso, dismissed_at: nowIso })
    .eq('account_id', accountId)
    .eq('category', 'publish_unconfirmed')
    .filter('metadata->>contentId', 'eq', contentId);
  if (noticeError) logger.warn('Could not clear the notice for an answered post', { contentId });

  revalidatePath(`/planner/${contentId}`);
  revalidatePath('/planner');
  return { success: true };
}
