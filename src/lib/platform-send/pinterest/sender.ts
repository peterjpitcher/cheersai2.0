/**
 * Sends one pin. The PlatformSender contract is in ../senders.ts; this one is
 * built by a factory because it needs a way to force a token refresh and to
 * find the brand's default board. Server only.
 *
 * Creating a pin is not idempotent, so any answer that leaves it possible the
 * pin was made (a lost answer, a server error, a success without an id) is
 * `uncertain` and never re-sent. No reason holds a token, a signed image link
 * or Pinterest's own wording.
 */

import type { PinterestAccessTokenResult } from '@/lib/connections/pinterest-token';
import {
  PINTEREST_ID_PATTERN,
  PinterestApiError,
  createPinterestPin,
  type PinterestPinInput,
} from '@/lib/platform-send/pinterest/api';
import type { PlatformSender, SendInput, SendResult } from '@/lib/platform-send/senders';

export const PINTEREST_LIMITS = { title: 100, description: 800, altText: 500, link: 2048 } as const;

export interface PinterestSenderOptions {
  /** A new access token for the brand, used once after a 401. */
  refreshAccessToken: (accountId: string) => Promise<PinterestAccessTokenResult>;
  /** The board chosen when the brand connected, for a pin that names none. */
  getDefaultBoardId: (accountId: string, connectionId: string) => Promise<string | null>;
  apiBaseUrl?: string;
}

const failed = (code: string, reason: string): SendResult => ({ status: 'failed', code, reason });

const option = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Characters as Pinterest counts them, so an emoji is one and not two. */
const length = (value: string): number => Array.from(value).length;

const tooLong = (what: string, value: string, limit: number): SendResult | null =>
  length(value) > limit
    ? failed('too_long', `The pin ${what} is ${length(value)} characters. Pinterest allows ${limit}.`)
    : null;

function isHttpsLink(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

async function buildPin(
  input: SendInput,
  options: PinterestSenderOptions,
): Promise<{ pin: PinterestPinInput } | { result: SendResult }> {
  const title = option(input.options.pinTitle);
  const link = option(input.options.pinLink);
  const altText = option(input.options.pinAltText);
  const description = input.body.trim();

  let boardId = option(input.options.pinBoardId);
  if (!boardId) {
    try {
      boardId = (await options.getDefaultBoardId(input.accountId, input.connectionId)) ?? '';
    } catch {
      return { result: { status: 'retry', reason: 'We could not read the default board just now.' } };
    }
  }
  if (!PINTEREST_ID_PATTERN.test(boardId)) {
    return { result: failed('board_missing', 'No Pinterest board is chosen for this pin. Choose a board, then try again.') };
  }

  const imageUrl = input.mediaUrls[0];
  if (!imageUrl) return { result: failed('image_missing', 'A pin needs an image. Add one, then try again.') };

  const overLimit =
    tooLong('title', title, PINTEREST_LIMITS.title) ??
    tooLong('description', description, PINTEREST_LIMITS.description) ??
    tooLong('alt text', altText, PINTEREST_LIMITS.altText) ??
    tooLong('link', link, PINTEREST_LIMITS.link);
  if (overLimit) return { result: overLimit };

  if (link && !isHttpsLink(link)) {
    return { result: failed('link_not_https', 'The pin link must be a full web address starting with https.') };
  }

  return { pin: { boardId, imageUrl, title, description, link, altText } };
}

/** A 403 named as plainly as Pinterest's answer allows. */
function forbidden(error: PinterestApiError): SendResult {
  const code = error.code === null ? '' : ` (Pinterest code ${error.code})`;
  if (/PINNER_DATA_ACCESS_DENIED/i.test(error.detail)) {
    return failed('access_denied', `Pinterest does not allow this app to use a personal account's boards or pins${code}.`);
  }
  if (/trial|sandbox/i.test(error.detail)) {
    return failed('trial_access', `Pinterest refused this because the app only has Trial access${code}.`);
  }
  if (/scope/i.test(error.detail)) {
    return failed('missing_scope', `Pinterest says a permission is missing. Connect Pinterest again and allow everything it asks for${code}.`);
  }
  return failed('forbidden', `Pinterest does not allow this account to pin to that board${code}.`);
}

function mapError(error: PinterestApiError): SendResult {
  const { status } = error;
  if (status === null) return { status: 'uncertain', reason: 'Pinterest did not answer, so the pin may or may not exist.' };
  if (status === 403) return forbidden(error);
  if (status === 429) {
    return {
      status: 'retry',
      reason: 'Pinterest is limiting how often we can post. We will try again later.',
      ...(error.resetSeconds ? { retryAfterSeconds: error.resetSeconds } : {}),
    };
  }
  if (status >= 400 && status < 500 && status !== 408) {
    const code = error.code === null ? '' : `, code ${error.code}`;
    return failed(
      'refused',
      `Pinterest refused this pin (HTTP ${status}${code}). Check the board, title, link and image.`,
    );
  }
  return { status: 'uncertain', reason: `Pinterest answered with HTTP ${status}, so the pin may or may not exist.` };
}

/** One create call. `unauthorised` means nothing was made and a new token may help. */
async function createOnce(
  accessToken: string,
  pin: PinterestPinInput,
  signal: AbortSignal,
  apiBaseUrl: string | undefined,
): Promise<SendResult | 'unauthorised'> {
  if (signal.aborted) return { status: 'retry', reason: 'There was no time left to send the pin.' };
  try {
    const { id } = await createPinterestPin(accessToken, pin, { signal, apiBaseUrl });
    if (!id) return { status: 'uncertain', reason: 'Pinterest accepted the request but did not name the pin.' };
    return { status: 'sent', postId: id, postUrl: `https://www.pinterest.com/pin/${id}/` };
  } catch (error) {
    if (!(error instanceof PinterestApiError)) {
      return { status: 'uncertain', reason: 'Sending the pin stopped unexpectedly.' };
    }
    return error.status === 401 ? 'unauthorised' : mapError(error);
  }
}

export function createPinterestSender(options: PinterestSenderOptions): PlatformSender {
  return {
    platform: 'pinterest',
    async send(input: SendInput): Promise<SendResult> {
      const built = await buildPin(input, options);
      if ('result' in built) return built.result;

      const first = await createOnce(input.accessToken, built.pin, input.signal, options.apiBaseUrl);
      if (first !== 'unauthorised') return first;

      let refreshed: PinterestAccessTokenResult;
      try {
        refreshed = await options.refreshAccessToken(input.accountId);
      } catch {
        return { status: 'retry', reason: 'We could not renew the Pinterest sign-in just now.' };
      }
      if (!refreshed.ok) {
        return refreshed.reason === 'try_again'
          ? { status: 'retry', reason: 'We could not renew the Pinterest sign-in just now.' }
          : { status: 'reconnect', reason: 'Pinterest no longer accepts the sign-in.' };
      }

      const second = await createOnce(refreshed.accessToken, built.pin, input.signal, options.apiBaseUrl);
      return second === 'unauthorised' ? { status: 'reconnect', reason: 'Pinterest no longer accepts the sign-in.' } : second;
    },
  };
}
