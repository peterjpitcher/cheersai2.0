import { cookies, headers } from 'next/headers';
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';

import { BRAND_HEADER, BRAND_SWITCHED_MESSAGE, STALE_BRAND_COOKIE } from '@/lib/auth/action-signal';

/**
 * The brand on the screen is the brand that is changed.
 *
 * The active brand is one cookie shared by every tab, so a tab left open on
 * another brand would otherwise save into whichever brand was picked last.
 * Every action sends the brand its page was showing, and it must be the active
 * one. Pages being rendered are not checked: they show the active brand. Nor
 * are requests with no page behind them (crons, webhooks, sign-in callbacks),
 * which send no brand and are neither actions nor form posts. A form post with
 * no brand (a page whose script has not loaded) is refused: its brand is unknown.
 */

export class BrandSwitchedError extends Error {
  constructor() {
    super(BRAND_SWITCHED_MESSAGE);
    this.name = 'BrandSwitchedError';
  }
}

/** True while the server is drawing a page, including the redraw after an action. */
function isDrawingAPage(): boolean {
  const phase = workUnitAsyncStorage.getStore()?.phase;
  return phase === 'render' || phase === 'after';
}

function isFormPost(contentType: string | null): boolean {
  return /^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(contentType ?? '');
}

/**
 * Throws BrandSwitchedError (fail closed) when an action or route is asked to
 * work on a brand other than the one its page was showing, or when a server
 * action arrives without saying which brand that was.
 */
export async function assertPageBrand(activeAccountId: string): Promise<void> {
  if (isDrawingAPage()) return;
  const requestHeaders = await headers();
  const sent = requestHeaders.get(BRAND_HEADER);
  if (sent === activeAccountId) return;
  if (sent === null && !requestHeaders.get('next-action') && !isFormPost(requestHeaders.get('content-type'))) return;

  try {
    (await cookies()).set(STALE_BRAND_COOKIE, sent ?? '', { path: '/', maxAge: 60, sameSite: 'lax' });
  } catch {
    // The refusal below still stands; only the notice is lost.
  }
  throw new BrandSwitchedError();
}
