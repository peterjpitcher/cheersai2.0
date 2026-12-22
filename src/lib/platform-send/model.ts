/**
 * LinkedIn and Pinterest send jobs: the shape of a public.platform_send_jobs
 * row and the words used for its states
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, design point 4).
 * Pure and browser-safe: no env, no database.
 */

import { isPlatform, isUnbuiltPlatform, type MetaPlatform, type Platform } from '@/lib/platforms/registry';

/** The platforms the app sends itself. Facebook and Instagram go through the publish worker. */
export type SendPlatform = Exclude<Platform, MetaPlatform>;
export const SEND_PLATFORMS = ['linkedin', 'pinterest'] as const satisfies readonly SendPlatform[];

export function isSendPlatform(value: unknown): value is SendPlatform {
  return isPlatform(value) && isUnbuiltPlatform(value);
}

export const PLATFORM_SEND_STATES = ['pending', 'sending', 'sent', 'failed', 'uncertain', 'held'] as const;
export type PlatformSendState = (typeof PLATFORM_SEND_STATES)[number];

/** A public.platform_send_jobs row, as the service client returns it. */
export interface PlatformSendJobRow {
  id: string;
  account_id: string;
  content_item_id: string;
  platform: SendPlatform;
  state: PlatformSendState;
  hold_reason: string | null;
  scheduled_for: string;
  attempts: number;
  next_attempt_at: string | null;
  claimed_at: string | null;
  sent_at: string | null;
  platform_post_id: string | null;
  platform_post_url: string | null;
  last_error: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

export const PLATFORM_SEND_COLUMNS =
  'id, account_id, content_item_id, platform, state, hold_reason, scheduled_for, attempts, next_attempt_at, claimed_at, sent_at, platform_post_id, platform_post_url, last_error, error_code, created_at, updated_at';

export interface PlatformSendJob {
  id: string;
  accountId: string;
  contentItemId: string;
  platform: SendPlatform;
  state: PlatformSendState;
  holdReason: string | null;
  scheduledFor: string;
  attempts: number;
  nextAttemptAt: string | null;
  claimedAt: string | null;
  sentAt: string | null;
  platformPostId: string | null;
  platformPostUrl: string | null;
  lastError: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toPlatformSendJob(row: PlatformSendJobRow): PlatformSendJob {
  return {
    id: row.id,
    accountId: row.account_id,
    contentItemId: row.content_item_id,
    platform: row.platform,
    state: row.state,
    holdReason: row.hold_reason,
    scheduledFor: row.scheduled_for,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    claimedAt: row.claimed_at,
    sentAt: row.sent_at,
    platformPostId: row.platform_post_id,
    platformPostUrl: row.platform_post_url,
    lastError: row.last_error,
    errorCode: row.error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Plain words for why a job failed or is waiting. The keys are stored as error_code. */
export const PLATFORM_SEND_REASONS = {
  switched_off: 'Posting to this platform was switched off for this brand, so the post was not sent.',
  connection_missing: 'The connection is not active, so the post was not sent. Reconnect it, then try again.',
  reconnect_needed: 'The connection needs to be reconnected before this can be sent.',
  too_late: 'The post was more than a day late, so it was not sent.',
  no_content: 'There is no wording or image to send.',
  media_missing: 'An image on this post could not be found.',
  media_unavailable: 'We could not read the image just now. We will try again shortly.',
  token_unavailable: 'We could not get access to the account just now. We will try again shortly.',
  still_failing: 'The platform kept refusing or timing out, so we stopped trying.',
  refused: 'The platform refused this post.',
  cannot_confirm: 'We could not confirm whether the post was received. Check the page before sending it again.',
  on_hold: "This brand's subscription does not allow publishing, so the post is on hold.",
} as const;

export type PlatformSendReason = keyof typeof PLATFORM_SEND_REASONS;

/** hold_reason for a brand whose subscription does not let it publish. */
export const ENTITLEMENT_HOLD = 'entitlement';
