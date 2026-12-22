/**
 * What media a LinkedIn post or a pin can carry, checked before anything is
 * written (tasks/SPEC-linkedin-pinterest-and-new-brands.md). Pure and
 * browser-safe.
 */

import type { SendPlatform } from '@/lib/platform-send/model';
import { PIN_MESSAGES } from '@/lib/publishing/pin';

export const LINKEDIN_MAX_IMAGES = 20;

export const SEND_MEDIA_MESSAGES = {
  linkedInCount: `LinkedIn posts can carry up to ${LINKEDIN_MAX_IMAGES} images.`,
  linkedInType: 'LinkedIn posts can only carry images here, not video.',
  pinType: 'A pin needs an image, not a video.',
  pinCount: 'A pin carries one image. Choose a single image, then try again.',
} as const;

/**
 * Why this media cannot go to the platform, or null. A pin takes the first
 * image; `alone` says no other platform is taking the rest, so more than one
 * would be dropped without the owner knowing.
 */
export function sendMediaProblem(
  platform: SendPlatform,
  mediaTypes: ReadonlyArray<string | null | undefined>,
  { alone }: { alone: boolean },
): string | null {
  if (platform === 'linkedin') {
    if (mediaTypes.length > LINKEDIN_MAX_IMAGES) return SEND_MEDIA_MESSAGES.linkedInCount;
    return mediaTypes.some((type) => type !== 'image') ? SEND_MEDIA_MESSAGES.linkedInType : null;
  }
  if (!mediaTypes.length) return PIN_MESSAGES.noImage;
  if (mediaTypes[0] !== 'image') return SEND_MEDIA_MESSAGES.pinType;
  return alone && mediaTypes.length > 1 ? SEND_MEDIA_MESSAGES.pinCount : null;
}
