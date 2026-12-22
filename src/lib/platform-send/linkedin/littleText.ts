/**
 * LinkedIn's "little text" format, used by the post commentary. Every reserved
 * character must be backslash-escaped even when it is not used as markup, or
 * LinkedIn reads it as markup and cuts or refuses the post.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 */

const RESERVED = /[|{}@[\]()<>#\\*_~]/g;

/** A hashtag at the start of a word. The `#` in a web address is not one. */
const HASHTAG = /(^|\s)#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu;

export function escapeLittleText(value: string): string {
  return value.replace(RESERVED, (character) => `\\${character}`);
}

/** Post wording as commentary: escaped, with hashtags written as hashtag templates so they stay links. */
export function toCommentary(body: string): string {
  let out = '';
  let last = 0;
  for (const match of body.matchAll(HASHTAG)) {
    const [whole, lead, word] = match;
    const start = match.index ?? 0;
    out += escapeLittleText(body.slice(last, start)) + lead + `{hashtag|\\#|${escapeLittleText(word ?? '')}}`;
    last = start + whole.length;
  }
  return out + escapeLittleText(body.slice(last));
}
