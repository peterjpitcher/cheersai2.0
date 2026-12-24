/**
 * What a Facebook or Instagram post must satisfy before it may be scheduled,
 * and how far in the past a time may be. Pure and browser-safe, so the wizard
 * card, the batch write and preflight all say the same thing.
 */

import type { MetaPlatform } from '@/lib/platforms/registry';

export const META_CAPTION_LIMITS: Record<MetaPlatform, number> = { facebook: 63_206, instagram: 2_200 };
export const INSTAGRAM_MAX_HASHTAGS = 5;

export const POST_MESSAGES = {
  imageMissing: 'Attach at least one media asset before scheduling.',
  oneImage: 'Facebook and Instagram posts carry one image. Choose a single image, then try again.',
  imageOnly: 'Facebook and Instagram posts can only carry images, not video.',
  bodyMissing: 'Add post copy before scheduling.',
  facebookTooLong: 'Facebook posts can be up to 63,206 characters. Shorten it before scheduling.',
  instagramTooLong: 'Instagram posts can be up to 2,200 characters. Shorten it before scheduling.',
  instagramHashtags: 'Instagram allows up to 5 hashtags. Remove some before scheduling.',
  timePassed: 'That time has passed. Choose a new time.',
} as const;

export interface PostRuleIssue {
  code: string;
  message: string;
}

/** The sender carries one image and no video. */
export function metaFeedMediaIssues(mediaTypes: ReadonlyArray<string | null | undefined>): PostRuleIssue[] {
  if (mediaTypes.length > 1) return [{ code: 'media_count', message: POST_MESSAGES.oneImage }];
  return mediaTypes.some((type) => type === 'video') ? [{ code: 'media_type', message: POST_MESSAGES.imageOnly }] : [];
}

/** Length and hashtag limits of a caption as it will be sent. */
export function metaCaptionLimitIssues(platform: MetaPlatform, body: string): PostRuleIssue[] {
  const issues: PostRuleIssue[] = [];
  if (body.length > META_CAPTION_LIMITS[platform]) {
    issues.push({
      code: 'body_too_long',
      message: platform === 'instagram' ? POST_MESSAGES.instagramTooLong : POST_MESSAGES.facebookTooLong,
    });
  }
  if (platform === 'instagram' && (body.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0) > INSTAGRAM_MAX_HASHTAGS) {
    issues.push({ code: 'hashtag_limit', message: POST_MESSAGES.instagramHashtags });
  }
  return issues;
}

/**
 * Everything wrong with a new Facebook or Instagram feed post. Instagram needs
 * a picture; Facebook can send words alone.
 */
export function metaFeedPostIssues(
  platform: MetaPlatform,
  mediaTypes: ReadonlyArray<string | null | undefined>,
  body: string,
): PostRuleIssue[] {
  const issues: PostRuleIssue[] = [];
  if (platform === 'instagram' && !mediaTypes.length) {
    issues.push({ code: 'media_missing', message: POST_MESSAGES.imageMissing });
  }
  issues.push(...metaFeedMediaIssues(mediaTypes));
  if (!body.trim()) issues.push({ code: 'body_missing', message: POST_MESSAGES.bodyMissing });
  issues.push(...metaCaptionLimitIssues(platform, body));
  return issues;
}

/** Room for the seconds between choosing "now" and the write reaching the server. */
export const PAST_TIME_TOLERANCE_MS = 5 * 60_000;

/** Whether a time is too far gone to be scheduled. An unreadable time counts as gone. */
export function hasTimePassed(iso: string, nowMs: number = Date.now()): boolean {
  const at = Date.parse(iso);
  return Number.isNaN(at) || at < nowMs - PAST_TIME_TOLERANCE_MS;
}
