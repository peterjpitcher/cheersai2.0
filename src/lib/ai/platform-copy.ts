import type { PostprocessResult } from '@/lib/ai/postprocess';
import type { PlatformCopy } from '@/types/content';

/** The link, board and alt text the owner chose survive a rewrite of the words. */
export function keepPinFields(previous: PlatformCopy | null | undefined, next: PlatformCopy): PlatformCopy {
  const before = previous?.pinterest;
  if (!before || !next.pinterest) return next;
  const kept: Partial<NonNullable<PlatformCopy['pinterest']>> = {
    ...(before.link !== undefined ? { link: before.link } : {}),
    ...(before.boardId !== undefined ? { boardId: before.boardId } : {}),
    ...(before.altText !== undefined ? { altText: before.altText } : {}),
  };
  return { ...next, pinterest: { ...next.pinterest, ...kept } };
}

/**
 * Convert the model's snake_case reply to the camelCase PlatformCopy that the
 * wizard shows, the scheduler stores as preview_data.structuredCopy and
 * composePublishBody turns into the published text.
 */
export function toPlatformCopy(raw: PostprocessResult['copy']): PlatformCopy {
  return {
    facebook: {
      body: raw.facebook.body,
      ctaText: raw.facebook.cta_text ?? undefined,
      hashtags: raw.facebook.hashtags ?? undefined,
    },
    instagram: {
      body: raw.instagram.body,
      hashtags: raw.instagram.hashtags ?? undefined,
      linkInBioLine: raw.instagram.link_in_bio_line ?? undefined,
    },
    ...(raw.linkedin ? { linkedin: { body: raw.linkedin.body, hashtags: raw.linkedin.hashtags ?? undefined } } : {}),
    ...(raw.pinterest
      ? { pinterest: { title: raw.pinterest.title, body: raw.pinterest.body, hashtags: raw.pinterest.hashtags ?? undefined } }
      : {}),
  };
}
