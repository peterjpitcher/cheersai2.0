/**
 * Compose publishable text from structured PlatformCopy per platform.
 *
 * The wizard's generate step shows the user reviewed copy with hashtags,
 * CTA text, and link-in-bio lines. This module assembles those parts into
 * the final body string that gets persisted in content_variants.body and
 * sent to the publish pipeline.
 */

import { isSendPlatform } from '@/lib/platform-send/model';
import type { CreatablePlatform } from '@/lib/platforms/registry';
import type { ContentType, PlatformCopy, PlatformCtaLinks } from '@/types/content';
import {
  normalizeHashtags,
  resolvePlatformCtaUrl,
  sanitizeCtaText,
  sanitizePublishBody,
} from '@/lib/publishing/copy-rules';

/** Union of all platform-specific copy shapes */
type PlatformCopyEntry = NonNullable<PlatformCopy[CreatablePlatform]>;

interface ComposeOptions {
  ctaLinks?: PlatformCtaLinks | null;
  contentType?: ContentType;
  /** Custom CTA button text (overrides the AI-suggested and default CTA text). */
  ctaLabel?: string | null;
}

/**
 * Compose the full publishable body text for a given platform.
 *
 * - Facebook: body + ctaText + hashtags
 * - Instagram: body + linkInBioLine + hashtags
 * - LinkedIn: body + link line (when a link is set and not already in the body) + hashtags
 * - Pinterest: body + hashtags (the link travels as a field of the pin)
 */
export function composePublishBody(
  platform: CreatablePlatform,
  copy: PlatformCopyEntry,
  options: ComposeOptions = {},
): string {
  if (typeof copy.publishBodyOverride === 'string') {
    return copy.publishBodyOverride.replace(/\r\n/g, '\n').trim();
  }

  const body = sanitizePublishBody(platform, copy.body);
  const parts: string[] = body ? [body] : [];
  const ctaUrl = resolvePlatformCtaUrl(platform, options.ctaLinks);

  if (platform === 'facebook') {
    const fb = copy as PlatformCopy['facebook'];
    // Custom campaign CTA label wins over the AI-suggested text and the default.
    const ctaText = sanitizeCtaText(
      options.ctaLabel?.trim() || fb.ctaText?.trim() || (ctaUrl ? defaultCtaText(options.contentType) : ''),
    );
    if (ctaText && ctaUrl) {
      parts.push(`${ctaText.replace(/[:.!?]+$/g, '')}: ${ctaUrl}`);
    } else if (ctaText) {
      parts.push(ctaText);
    }
    const hashtags = normalizeHashtags(fb.hashtags, 'facebook');
    if (hashtags?.length) parts.push(hashtags.join(' '));
  }

  if (platform === 'linkedin') {
    if (ctaUrl && !body.includes(ctaUrl)) {
      const label = sanitizeCtaText(options.ctaLabel?.trim()) || 'Find out more';
      parts.push(`${label.replace(/[:.!?]+$/g, '')}: ${ctaUrl}`);
    }
    const hashtags = normalizeHashtags(copy.hashtags, 'linkedin');
    if (hashtags?.length) parts.push(hashtags.join(' '));
  }

  if (platform === 'pinterest') {
    // The link is the pin's own field, so the description carries none.
    const hashtags = normalizeHashtags(copy.hashtags, 'pinterest');
    if (hashtags?.length) parts.push(hashtags.join(' '));
  }

  if (platform === 'instagram') {
    const ig = copy as PlatformCopy['instagram'];
    const linkLine = sanitizeCtaText(ig.linkInBioLine?.trim() || (ctaUrl ? defaultLinkInBioLine(options.contentType) : ''));
    if (linkLine) parts.push(linkLine);
    const hashtags = normalizeHashtags(ig.hashtags, 'instagram');
    if (hashtags?.length) parts.push(hashtags.join(' '));
  }

  return parts.join('\n\n');
}

/**
 * Whether a selected platform still has to be written for this post. LinkedIn
 * and Pinterest must have words to go out, so an emptied caption counts. Facebook and
 * Instagram count only when never written (a LinkedIn-only generation leaves
 * them blank); what the owner has edited is theirs.
 */
export function needsCopy(platform: CreatablePlatform, copy: PlatformCopyEntry | null | undefined): boolean {
  if (!copy) return true;
  if (!isSendPlatform(platform)) return copy.publishBodyOverride === undefined && !copy.body?.trim();
  return typeof copy.publishBodyOverride === 'string'
    ? !copy.publishBodyOverride.trim()
    : !sanitizePublishBody(platform, copy.body ?? '').trim();
}

/**
 * Build the preview_data JSONB payload for a content variant.
 * Stores the full structured copy for audit/edit fidelity, plus
 * optional slot context for the publishing pipeline.
 */
export function buildPreviewData(
  platform: CreatablePlatform,
  copy: PlatformCopyEntry,
  slotContext?: { slotLabel?: string; slotKey?: string; brief?: Record<string, unknown> },
  options: ComposeOptions = {},
): Record<string, unknown> {
  const ctaUrl = resolvePlatformCtaUrl(platform, options.ctaLinks);

  const pin = platform === 'pinterest' ? (copy as NonNullable<PlatformCopy['pinterest']>) : null;

  return {
    structuredCopy: copy,
    platform,
    ...(pin
      ? {
          pinTitle: pin.title?.trim() ?? '',
          pinLink: pin.link?.trim() ?? '',
          pinBoardId: pin.boardId?.trim() ?? '',
          pinAltText: pin.altText?.trim() ?? '',
        }
      : {}),
    ...(ctaUrl
      ? {
          ctaUrl,
          cta: {
            url: ctaUrl,
          },
        }
      : {}),
    ...(slotContext ?? {}),
  };
}

function defaultCtaText(contentType?: ContentType): string {
  switch (contentType) {
    case 'event':
      return 'Book now';
    case 'weekly_recurring':
      return 'Book a table';
    case 'promotion':
    case 'instant_post':
    case 'story':
    default:
      return 'Learn more';
  }
}

function defaultLinkInBioLine(contentType?: ContentType): string {
  switch (contentType) {
    case 'event':
      return 'Link in bio to book';
    case 'weekly_recurring':
      return 'Link in bio to book a table';
    default:
      return 'Details in bio';
  }
}
