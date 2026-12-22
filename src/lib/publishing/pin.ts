/**
 * A pin's own fields (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Pieces 5
 * and 6): limits, the default link and what is wrong with them. Shared by the
 * wizard, the scheduling path, preflight and the sender. Pure and browser-safe.
 */

export const PINTEREST_LIMITS = { title: 100, description: 800, altText: 500, link: 2048 } as const;

/** Board and pin ids are digits only. */
export const PINTEREST_ID_PATTERN = /^\d{1,32}$/;

export const PIN_MESSAGES = {
  noDescription: 'A Pinterest pin has no description. Write or generate the Pinterest copy, then try again.',
  noImage: 'A pin needs an image. Add one, then try again.',
  linkMissing: 'A pin needs a destination link starting with https. Add one, then try again.',
  boardMissing: 'No Pinterest board is chosen for this pin. Connect Pinterest or choose a board, then try again.',
  titleTooLong: `A pin title can be up to ${PINTEREST_LIMITS.title} characters.`,
  altTextTooLong: `Pin alt text can be up to ${PINTEREST_LIMITS.altText} characters.`,
  descriptionTooLong: `A pin description can be up to ${PINTEREST_LIMITS.description} characters.`,
  linkTooLong: `A pin link can be up to ${PINTEREST_LIMITS.link} characters.`,
} as const;

/** Characters as Pinterest counts them, so an emoji is one and not two. */
export const pinLength = (value: string): number => Array.from(value).length;

export function isHttpsLink(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The link a pin goes to. What the owner typed wins, even when they emptied it.
 * Otherwise the post's own link, then the brand's website, whichever is https.
 */
export function resolvePinLink(
  typed: string | null | undefined,
  postLink?: string | null,
  websiteUrl?: string | null,
): string {
  if (typeof typed === 'string') return typed.trim();
  return [postLink, websiteUrl].map((value) => value?.trim() ?? '').find(isHttpsLink) ?? '';
}

/** Why these title, link and alt text cannot be sent, or null. */
export function pinFieldProblem({
  title,
  link,
  altText,
}: {
  title?: string | null;
  link: string;
  altText?: string | null;
}): string | null {
  if (pinLength(title?.trim() ?? '') > PINTEREST_LIMITS.title) return PIN_MESSAGES.titleTooLong;
  if (pinLength(altText?.trim() ?? '') > PINTEREST_LIMITS.altText) return PIN_MESSAGES.altTextTooLong;
  if (!isHttpsLink(link)) return PIN_MESSAGES.linkMissing;
  if (pinLength(link) > PINTEREST_LIMITS.link) return PIN_MESSAGES.linkTooLong;
  return null;
}
