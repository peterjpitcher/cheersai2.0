/**
 * Tells the owner about a post that did not go out, the same way for Facebook,
 * Instagram, LinkedIn, Pinterest and Google: one in-app notice and one email
 * per failure. Server only; service-role client.
 *
 * The senders record the state (and most raise the notice themselves); this
 * reads the failed rows, adds the notice where there is none, and emails once.
 * A post that will be retried is not in a failed state, so nobody is emailed.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { env } from '@/env';
import { sendEmail } from '@/lib/email/resend';
import {
  emailOnce,
  type EmailOnceResult,
  escapeHtml,
  loadRecipient,
  markEmailOff,
  NOTICE_COLUMNS,
  type NoticeRow,
} from '@/lib/notifications/email-once';
import { classifyUrgency } from '@/lib/notifications/routing';
import { PLATFORM_SEND_REASONS } from '@/lib/platform-send/model';
import { describePublishFailure, type PublishFailureKind } from '@/lib/publishing/failure-messages';

import { TOO_LATE_MESSAGE } from '../../../supabase/functions/publish-queue/limits';
import { isUnconfirmedJob } from '../../../supabase/functions/_shared/publish-unconfirmed';

/** How far back to look. Long enough to ride out a day of email trouble. */
export const FAILURE_LOOKBACK_MS = 48 * 60 * 60 * 1000;
/** A notice and the state it reports are stamped by different clocks. */
const CLOCK_SLACK_MS = 60 * 1000;

/** Notices that mean "the owner has already been told of this in the app". */
const NOTICE_CATEGORIES = [
  'publish_failed',
  'story_publish_failed',
  'publish_unconfirmed',
  'platform_post_failed',
  'platform_post_unconfirmed',
  'platform_reconnect_needed',
  'google_post_failed',
  'google_post_rejected',
  'google_post_unconfirmed',
  'google_reconnect_needed',
] as const;
/** Written by the earlier email paths: the owner has had the email too. */
const EMAILED_CATEGORIES = ['publish_failed_email_sent', 'publish_failed_immediate'] as const;

export type FailedPlatform = 'facebook' | 'instagram' | 'linkedin' | 'pinterest' | 'google';

export interface PostFailure {
  jobId: string;
  accountId: string;
  contentId: string;
  platform: FailedPlatform;
  placement: string;
  outcome: 'failed' | 'unconfirmed' | 'rejected';
  /** Plain words for the owner. */
  reason: string | null;
  /** When this failure happened: a notice older than this is about an earlier one. */
  since: string;
  /** False for something the owner cannot put right: the operator is told as well. */
  ownerCanFix: boolean;
  /** False for a state the sender announces itself once it is sure. */
  mayRaiseNotice: boolean;
}

const NAMES: Record<FailedPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
  google: 'Google',
};

const NOT_THE_OWNERS_KINDS: ReadonlySet<PublishFailureKind> = new Set<PublishFailureKind>([
  'unknown',
  'temporary',
  'rate_limit',
  'banner',
  'image_load',
  'media_fetch',
  'media_processing',
]);
const NOT_THE_OWNERS_CODES: ReadonlySet<string> = new Set(['still_failing', 'too_late', 'token_unavailable']);

function noticeCategory(failure: PostFailure): string {
  const unconfirmed = failure.outcome === 'unconfirmed';
  if (failure.platform === 'google') {
    if (failure.outcome === 'rejected') return 'google_post_rejected';
    return unconfirmed ? 'google_post_unconfirmed' : 'google_post_failed';
  }
  if (failure.platform === 'linkedin' || failure.platform === 'pinterest') {
    return unconfirmed ? 'platform_post_unconfirmed' : 'platform_post_failed';
  }
  if (unconfirmed) return 'publish_unconfirmed';
  return failure.placement === 'story' ? 'story_publish_failed' : 'publish_failed';
}

function headline(failure: PostFailure): string {
  const name = NAMES[failure.platform];
  if (failure.outcome === 'unconfirmed') return `Did this post go out? We could not confirm a ${name} post`;
  if (failure.outcome === 'rejected') return 'Google rejected a post';
  return `${/^[aeiou]/i.test(name) ? 'An' : 'A'} ${name} post was not published`;
}

export function failureEmail(failure: PostFailure, displayName: string | null): { subject: string; html: string } {
  const name = NAMES[failure.platform];
  const link = `${env.client.NEXT_PUBLIC_SITE_URL}/planner/${failure.contentId}`;
  const greeting = displayName ? `Hi ${displayName},` : 'Hi,';
  const body =
    failure.outcome === 'unconfirmed'
      ? `<p>We could not confirm that one of your posts reached <strong>${name}</strong>. We have not sent it again, so that it cannot appear twice.</p>
<p>Check ${name}, then <a href="${link}">tell us whether it is there</a>.</p>`
      : `<p>${failure.outcome === 'rejected' ? 'Google rejected one of your posts.' : `We could not publish one of your posts to <strong>${name}</strong>.`}</p>
${failure.reason ? `<p>${escapeHtml(failure.reason)}</p>` : ''}
<p><a href="${link}">Open the post</a> to put it right.</p>`;
  const subject =
    failure.outcome === 'unconfirmed'
      ? `Did your ${name} post go out? Please check`
      : `Your ${name} post was not published: action needed`;
  return { subject, html: `<p>${escapeHtml(greeting)}</p>\n${body}\n<p>Cheers by Orange Jelly</p>` };
}

type ContentRow = { id: string; account_id: string; platform: string | null; placement: string | null; deleted_at: string | null };

async function loadContent(db: SupabaseClient, ids: string[]): Promise<Map<string, ContentRow>> {
  if (!ids.length) return new Map();
  const { data, error } = await db
    .from('content_items')
    .select('id, account_id, platform, placement, deleted_at')
    .in('id', ids);
  if (error) throw new Error(`Posts could not be read: ${error.message}`);
  return new Map(((data ?? []) as ContentRow[]).map((row) => [row.id, row]));
}

type MetaJob = {
  id: string;
  content_item_id: string;
  status: string;
  last_error: string | null;
  error_message: string | null;
  error_code: string | null;
  updated_at: string;
};
type SendJob = {
  id: string;
  content_item_id: string;
  state: string;
  error_code: string | null;
  last_error: string | null;
  updated_at: string;
};
type GoogleRow = {
  id: string;
  content_item_id: string;
  state: string;
  google_state: string | null;
  hold_reason: string | null;
  last_error: string | null;
  claimed_at: string | null;
  sent_at: string | null;
  updated_at: string;
};

/** Every post that has finished badly since the cut-off, across all five platforms. */
export async function loadRecentFailures(db: SupabaseClient, now: Date = new Date()): Promise<PostFailure[]> {
  const cutoff = new Date(now.getTime() - FAILURE_LOOKBACK_MS).toISOString();

  const meta = await db
    .from('publish_jobs')
    .select('id, content_item_id, status, last_error, error_message, error_code, updated_at')
    .in('status', ['failed', 'uncertain'])
    // An archived or auto-resolved failure needs nobody.
    .is('resolved_at', null)
    .gt('updated_at', cutoff);
  if (meta.error) throw new Error(`Publish jobs could not be read: ${meta.error.message}`);

  const sends = await db
    .from('platform_send_jobs')
    .select('id, content_item_id, state, error_code, last_error, updated_at')
    .in('state', ['failed', 'uncertain'])
    .gt('updated_at', cutoff);
  if (sends.error) throw new Error(`Send jobs could not be read: ${sends.error.message}`);

  const google = await db
    .from('gbp_posts')
    .select('id, content_item_id, state, google_state, hold_reason, last_error, claimed_at, sent_at, updated_at')
    .in('state', ['failed', 'uncertain', 'skipped', 'sent'])
    .gt('updated_at', cutoff);
  if (google.error) throw new Error(`Google posts could not be read: ${google.error.message}`);

  const metaJobs = (meta.data ?? []) as MetaJob[];
  const sendJobs = (sends.data ?? []) as SendJob[];
  const googleRows = ((google.data ?? []) as GoogleRow[]).filter(
    (row) =>
      row.state === 'failed' ||
      row.state === 'uncertain' ||
      (row.state === 'skipped' && row.hold_reason === 'too_late') ||
      (row.state === 'sent' && row.google_state === 'REJECTED'),
  );
  const content = await loadContent(db, [...new Set([...metaJobs, ...sendJobs, ...googleRows].map((row) => row.content_item_id))]);

  const failures: PostFailure[] = [];
  const add = (contentId: string, build: (item: ContentRow) => Omit<PostFailure, 'contentId' | 'accountId' | 'placement'>) => {
    const item = content.get(contentId);
    if (!item || item.deleted_at) return;
    failures.push({ contentId, accountId: item.account_id, placement: item.placement ?? 'feed', ...build(item) });
  };

  for (const job of metaJobs) {
    add(job.content_item_id, (item) => {
      const unconfirmed = isUnconfirmedJob(job);
      const stored = job.last_error ?? job.error_message;
      const described = describePublishFailure({
        error: stored,
        platform: item.platform,
        placement: item.placement,
        errorCode: job.error_code,
      });
      return {
        jobId: job.id,
        platform: item.platform === 'instagram' ? 'instagram' : 'facebook',
        outcome: unconfirmed ? 'unconfirmed' : 'failed',
        reason: described?.message ?? null,
        since: job.updated_at,
        ownerCanFix: unconfirmed || (stored !== TOO_LATE_MESSAGE && !(described && NOT_THE_OWNERS_KINDS.has(described.kind))),
        mayRaiseNotice: true,
      };
    });
  }

  for (const job of sendJobs) {
    add(job.content_item_id, (item) => ({
      jobId: job.id,
      platform: item.platform === 'pinterest' ? 'pinterest' : 'linkedin',
      outcome: job.state === 'uncertain' ? 'unconfirmed' : 'failed',
      reason: job.state === 'uncertain' ? PLATFORM_SEND_REASONS.cannot_confirm : job.last_error,
      since: job.updated_at,
      ownerCanFix: !NOT_THE_OWNERS_CODES.has(job.error_code ?? ''),
      mayRaiseNotice: true,
    }));
  }

  for (const row of googleRows) {
    add(row.content_item_id, () => ({
      jobId: row.id,
      platform: 'google',
      outcome: row.state === 'uncertain' ? 'unconfirmed' : row.state === 'sent' ? 'rejected' : 'failed',
      reason: row.state === 'sent' ? 'It will not be sent again automatically.' : row.last_error,
      since: (row.state === 'sent' ? row.sent_at : row.claimed_at) ?? row.updated_at,
      ownerCanFix: !NOT_THE_OWNERS_CODES.has(row.hold_reason ?? ''),
      // The sender waits before calling a Google send unconfirmed: so do we.
      mayRaiseNotice: row.state !== 'uncertain',
    }));
  }

  return failures;
}

function isAbout(notice: NoticeRow, jobId: string): boolean {
  return notice.resource_id === jobId || notice.metadata?.jobId === jobId || notice.metadata?.job_id === jobId;
}

async function findNotices(db: SupabaseClient, failure: PostFailure): Promise<NoticeRow[] | null> {
  const { data, error } = await db
    .from('notifications')
    .select(NOTICE_COLUMNS)
    .eq('account_id', failure.accountId)
    .in('category', [...NOTICE_CATEGORIES, ...EMAILED_CATEGORIES])
    .gte('created_at', new Date(Date.parse(failure.since) - CLOCK_SLACK_MS).toISOString());
  if (error) return null;
  return ((data ?? []) as NoticeRow[]).filter((notice) => isAbout(notice, failure.jobId));
}

async function raiseNotice(db: SupabaseClient, failure: PostFailure): Promise<boolean> {
  const category = noticeCategory(failure);
  const title = headline(failure);
  const { error } = await db.from('notifications').insert({
    account_id: failure.accountId,
    category,
    urgency: classifyUrgency(category),
    title,
    message: title,
    body: failure.reason,
    resource_type:
      failure.platform === 'google' ? 'google_post' : failure.platform === 'linkedin' || failure.platform === 'pinterest' ? 'platform_send_job' : 'publish_job',
    resource_id: failure.jobId,
    metadata: { jobId: failure.jobId, contentId: failure.contentId, platform: failure.platform, placement: failure.placement },
  });
  if (error) console.error('[notifications] could not store a failure notice', error.message);
  return !error;
}

/** A copy of its own claim, so it goes even when the owner has failure emails off. */
async function copyOperator(db: SupabaseClient, failure: PostFailure, notice: NoticeRow): Promise<EmailOnceResult | null> {
  const operator = env.server.OPERATOR_ALERT_EMAIL;
  if (failure.ownerCanFix || !operator) return null;
  return emailOnce(
    db,
    failure.accountId,
    notice,
    () =>
      sendEmail({
        to: operator,
        subject: `[Cheers operator] ${NAMES[failure.platform]} post not published`,
        html: `<p>A post failed for a reason its owner cannot put right.</p>
<p>Brand id: ${escapeHtml(failure.accountId)}<br>Post id: ${escapeHtml(failure.contentId)}<br>Job id: ${escapeHtml(failure.jobId)}</p>
<p>${escapeHtml(failure.reason ?? 'No reason was recorded.')}</p>`,
        required: true,
      }),
    { key: 'operatorEmail' },
  );
}

export type TellOwnerResult = 'emailed' | 'already' | 'no_email' | 'waiting' | 'failed';

/** The one place an owner is told about a failed post. Safe to call any number of times. */
export async function tellOwnerPostFailed(db: SupabaseClient, failure: PostFailure): Promise<TellOwnerResult> {
  let notices = await findNotices(db, failure);
  if (!notices) return 'failed';
  if (notices.some((notice) => (EMAILED_CATEGORIES as readonly string[]).includes(notice.category ?? ''))) return 'already';
  if (!notices.length) {
    if (!failure.mayRaiseNotice) return 'waiting';
    // A notice that cannot be stored is logged and tried again on the next run.
    if (!(await raiseNotice(db, failure))) return 'failed';
    notices = await findNotices(db, failure);
    if (!notices?.length) return 'failed';
  }

  // Older notices for the same job may exist: one already dealt with settles it.
  const notice = notices.find((row) => row.metadata?.email) ?? notices[0]!;
  const operatorFailed = (await copyOperator(db, failure, notice)) === 'failed';
  if (notice.metadata?.email === 'sent') return operatorFailed ? 'failed' : 'already';

  const recipient = await loadRecipient(db, failure.accountId, 'emailFailures');
  if (!recipient) return 'failed';
  const { email } = recipient;
  if (!email || !recipient.wantsEmail) {
    await markEmailOff(db, failure.accountId, notice);
    return operatorFailed ? 'failed' : 'no_email';
  }
  const result = await emailOnce(db, failure.accountId, notice, () =>
    sendEmail({ to: email, ...failureEmail(failure, recipient.displayName), required: true }),
  );
  if (operatorFailed) return 'failed';
  return result === 'sent' ? 'emailed' : result;
}

export interface FailureSweep {
  processed: number;
  emailed: number;
  skipped: number;
  errors: number;
}

export async function tellOwnersOfFailures(db: SupabaseClient, now: Date = new Date()): Promise<FailureSweep> {
  const failures = await loadRecentFailures(db, now);
  const sweep: FailureSweep = { processed: failures.length, emailed: 0, skipped: 0, errors: 0 };
  for (const failure of failures) {
    try {
      const result = await tellOwnerPostFailed(db, failure);
      if (result === 'emailed') sweep.emailed += 1;
      else if (result === 'failed') sweep.errors += 1;
      else sweep.skipped += 1;
    } catch (error) {
      sweep.errors += 1;
      console.error(`[notifications] could not tell the owner about job ${failure.jobId}`, error instanceof Error ? error.message : error);
    }
  }
  return sweep;
}
