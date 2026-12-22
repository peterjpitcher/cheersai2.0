/**
 * The pin fields of a batch, filled in and checked before anything is written
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 6). An empty board is
 * the connection's default, and a link that was never typed is the post's link
 * or the brand's website. Server only; every query is scoped by account_id.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { PINTEREST_PROVIDER } from '@/lib/connections/pinterest-messages';
import { composePublishBody } from '@/lib/publishing/compose-body';
import {
  PINTEREST_ID_PATTERN,
  PINTEREST_LIMITS,
  PIN_MESSAGES,
  isHttpsLink,
  pinFieldProblem,
  pinLength,
  resolvePinLink,
} from '@/lib/publishing/pin';
import type { ContentType, PlatformCopy } from '@/types/content';

export type PinCopy = NonNullable<PlatformCopy['pinterest']>;

export type PreparedPins = { ok: true; pins: PinCopy[] } | { ok: false; error: string };

const LOOKUP_FAILED = 'We could not check your Pinterest settings, so nothing was scheduled. Please try again.';

/** One entry per slot copy, in order. The caller has checked each has a description. */
export async function preparePins(
  supabase: SupabaseClient,
  accountId: string,
  {
    slotCopies,
    postLink,
    contentType,
  }: { slotCopies: Array<{ copy: PlatformCopy }>; postLink?: string; contentType: ContentType },
): Promise<PreparedPins> {
  const drafts = slotCopies.map((slot) => slot.copy.pinterest as PinCopy);

  let defaultBoardId = '';
  if (drafts.some((pin) => !pin.boardId?.trim())) {
    const { data, error } = await supabase
      .from('social_connections')
      .select('status, metadata')
      .eq('account_id', accountId)
      .eq('provider', PINTEREST_PROVIDER)
      .maybeSingle<{ status: string | null; metadata: Record<string, unknown> | null }>();
    if (error) return { ok: false, error: LOOKUP_FAILED };
    const stored = data?.status === 'active' ? data.metadata?.defaultBoardId : null;
    defaultBoardId = typeof stored === 'string' ? stored : '';
  }

  let websiteUrl: string | null = null;
  // A post link that is not https is no use for a pin, so the website is still wanted.
  if (drafts.some((pin) => pin.link === undefined) && !isHttpsLink(postLink?.trim() ?? '')) {
    const { data, error } = await supabase
      .from('link_in_bio_profiles')
      .select('website_url')
      .eq('account_id', accountId)
      .maybeSingle<{ website_url: string | null }>();
    if (error) return { ok: false, error: LOOKUP_FAILED };
    websiteUrl = data?.website_url ?? null;
  }

  const pins: PinCopy[] = [];
  for (const draft of drafts) {
    const pin: PinCopy = {
      ...draft,
      title: draft.title?.trim() ?? '',
      link: resolvePinLink(draft.link, postLink, websiteUrl),
      boardId: draft.boardId?.trim() || defaultBoardId,
      altText: draft.altText?.trim() ?? '',
    };
    const problem = pinFieldProblem({ title: pin.title, link: pin.link ?? '', altText: pin.altText });
    if (problem) return { ok: false, error: problem };
    if (!PINTEREST_ID_PATTERN.test(pin.boardId ?? '')) return { ok: false, error: PIN_MESSAGES.boardMissing };
    if (pinLength(composePublishBody('pinterest', pin, { contentType })) > PINTEREST_LIMITS.description) {
      return { ok: false, error: PIN_MESSAGES.descriptionTooLong };
    }
    pins.push(pin);
  }
  return { ok: true, pins };
}
