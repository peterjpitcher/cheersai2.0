/**
 * What a LinkedIn or Pinterest sender must do, and which ones exist. A job for a
 * platform with no registered sender waits as `pending`.
 *
 * Not the publish adapters in src/lib/providers/: those serve the unused QStash
 * path and cannot say "unconfirmed" or "reconnect".
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { linkedInSender } from '@/lib/platform-send/linkedin/sender';
import type { SendPlatform } from '@/lib/platform-send/model';
import { createWiredPinterestSender } from '@/lib/platform-send/pinterest/wired';

export interface SendInput {
  accountId: string;
  connectionId: string;
  /** Decrypted. Never log it or put it in a reason. */
  accessToken: string;
  body: string;
  /** The page or profile the connection posts as (social_connections.platform_account_id). */
  platformAccountId: string | null;
  /** Gets a new access token after the platform refused this one. */
  refreshAccessToken?: () => Promise<string>;
  /** Short-lived signed links, in the order the post holds its images. */
  mediaUrls: string[];
  /** Platform extras (for example a pin's board, title and link), from content_variants.preview_data. */
  options: Record<string, unknown>;
  /** Aborts when the sender's time is up. */
  signal: AbortSignal;
}

/**
 * - sent: the platform accepted the post
 * - retry: it was certainly not created, and trying later may work
 * - uncertain: it may have been created (a lost answer, a server error); never re-sent automatically
 * - failed: it was refused and trying again would not help
 * - reconnect: the account must be connected again
 *
 * A sender that throws is treated as uncertain.
 */
export type SendResult =
  | { status: 'sent'; postId: string; postUrl?: string }
  | { status: 'retry'; reason: string; retryAfterSeconds?: number }
  | { status: 'uncertain'; reason: string }
  | { status: 'failed'; reason: string; code: string }
  | { status: 'reconnect'; reason: string };

export interface PlatformSender {
  platform: SendPlatform;
  send(input: SendInput): Promise<SendResult>;
}

/** What a sender built per run needs. Without it only the LinkedIn sender exists. */
export interface SenderContext {
  /** Service-role client. */
  db: SupabaseClient;
  /** The host the Pinterest tokens came from. */
  pinterestApiBaseUrl?: string;
}

export function getPlatformSender(platform: SendPlatform, context?: SenderContext): PlatformSender | undefined {
  if (platform === 'linkedin') return linkedInSender;
  return context ? createWiredPinterestSender({ db: context.db, apiBaseUrl: context.pinterestApiBaseUrl }) : undefined;
}
