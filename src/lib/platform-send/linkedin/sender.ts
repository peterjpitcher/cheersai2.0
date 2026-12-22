/**
 * The LinkedIn company page sender
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 4). Server only.
 *
 * Posts API and Images API: text, one image, several images, or a link post
 * (article) when the wording carries a link and there is no image.
 *
 * Only the call that creates the post can end `uncertain`. Everything before it
 * (reading images, uploading them) creates nothing anyone can see, so a problem
 * there is a retry, a refusal or a reconnect. A create call that may have gone
 * through is never sent again from here.
 *
 * No reason returned here holds a token, a signed URL or the post's wording.
 */

import { LINKEDIN_ORGANISATION_URN_PATTERN } from '@/lib/connections/linkedin-messages';
import { ReconnectNeededError } from '@/lib/platform-send/errors';
import { LINKEDIN_API_BASE, linkedInHeaders } from '@/lib/platform-send/linkedin/http';
import { toCommentary } from '@/lib/platform-send/linkedin/littleText';
import type { PlatformSender, SendInput, SendResult } from '@/lib/platform-send/senders';

/** The longest commentary LinkedIn takes (stated on the UGC Post page; the Posts page gives no figure). */
export const LINKEDIN_MAX_CHARS = 3000;
/** The most images one multi-image post takes. */
export const LINKEDIN_MAX_IMAGES = 20;
const ACCEPTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif']);
const TITLE_LIMIT = 200;
const DESCRIPTION_LIMIT = 250;
const PLATFORM_MESSAGE_LIMIT = 200;

/** Ends the send early with a result. Only used before the create call. */
class Stop extends Error {
  constructor(readonly result: SendResult) {
    super('stopped');
  }
}

const failed = (code: string, reason: string): SendResult => ({ status: 'failed', code, reason });

const NOT_PERMITTED = failed(
  'not_permitted',
  'LinkedIn refused this. Check that the connected person is still an admin of the company page and that LinkedIn API access has been granted, then reconnect.',
);

function retryAfterSeconds(response: Response): number | undefined {
  const value = Number(response.headers.get('retry-after'));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function retry(reason: string, response?: Response): SendResult {
  const wait = response ? retryAfterSeconds(response) : undefined;
  return { status: 'retry', reason, ...(wait ? { retryAfterSeconds: wait } : {}) };
}

async function platformMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === 'string' ? body.message.slice(0, PLATFORM_MESSAGE_LIMIT) : '';
  } catch {
    return '';
  }
}

/** A call made before the post exists went wrong. */
async function beforeCreateFailure(response: Response, step: string): Promise<SendResult> {
  const { status } = response;
  if (status === 403) return NOT_PERMITTED;
  if (status === 408 || status === 409 || status === 429 || status >= 500) {
    return retry(`LinkedIn was busy while ${step} (${status}).`, response);
  }
  if (status === 426) {
    return failed('api_version', 'LinkedIn no longer accepts the version of its service that this app uses.');
  }
  return failed('refused', `LinkedIn refused the request while ${step} (${status}). ${await platformMessage(response)}`.trim());
}

/** Holds the token, and refreshes it at most once for the whole send. */
function session(input: SendInput, fetchImpl: typeof fetch) {
  let token = input.accessToken;
  let refreshing: Promise<string> | null = null;

  async function refresh(): Promise<string> {
    if (!input.refreshAccessToken) throw new Stop({ status: 'reconnect', reason: 'LinkedIn no longer accepts the sign-in.' });
    refreshing ??= input.refreshAccessToken();
    try {
      return await refreshing;
    } catch (error) {
      if (error instanceof ReconnectNeededError) {
        throw new Stop({ status: 'reconnect', reason: 'LinkedIn no longer accepts the sign-in.' });
      }
      throw new Stop(retry('We could not renew the LinkedIn sign-in just now.'));
    }
  }

  /** One authorised call. A 401 means nothing was done, so it is repeated once with a new token. */
  return async function call(url: string, init: RequestInit, headers: (token: string) => Record<string, string>): Promise<Response> {
    const request = (bearer: string): Promise<Response> =>
      fetchImpl(url, { ...init, headers: headers(bearer), signal: input.signal, redirect: 'error' });
    const used = token;
    let response = await request(used);
    if (response.status !== 401) return response;
    token = used === token ? await refresh() : token;
    response = await request(token);
    if (response.status === 401) throw new Stop({ status: 'reconnect', reason: 'LinkedIn no longer accepts the sign-in.' });
    return response;
  };
}

type Call = ReturnType<typeof session>;

const jsonHeaders = (token: string): Record<string, string> => ({ ...linkedInHeaders(token), 'Content-Type': 'application/json' });

/** The upload address comes from LinkedIn; the token only ever goes to LinkedIn over https. */
function isLinkedInUploadUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'linkedin.com' || url.hostname.endsWith('.linkedin.com'));
  } catch {
    return false;
  }
}

async function uploadImage(call: Call, fetchImpl: typeof fetch, input: SendInput, owner: string, mediaUrl: string): Promise<string> {
  const source = await fetchImpl(mediaUrl, { signal: input.signal });
  if (!source.ok) throw new Stop(retry('We could not read the image just now.'));
  const type = (source.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ACCEPTED_IMAGE_TYPES.has(type)) {
    throw new Stop(failed('image_type', 'LinkedIn only takes JPG, PNG or GIF images. Replace the image, then try again.'));
  }
  const bytes = await source.arrayBuffer();

  const initialised = await call(
    `${LINKEDIN_API_BASE}/images?action=initializeUpload`,
    { method: 'POST', body: JSON.stringify({ initializeUploadRequest: { owner } }) },
    jsonHeaders,
  );
  if (!initialised.ok) throw new Stop(await beforeCreateFailure(initialised, 'preparing an image upload'));
  const value = ((await initialised.json()) as { value?: { uploadUrl?: unknown; image?: unknown } }).value;
  const uploadUrl = typeof value?.uploadUrl === 'string' ? value.uploadUrl : '';
  const image = typeof value?.image === 'string' ? value.image : '';
  if (!image || !isLinkedInUploadUrl(uploadUrl)) {
    throw new Stop(retry('LinkedIn did not give a usable image upload address.'));
  }

  const uploaded = await call(uploadUrl, { method: 'PUT', body: bytes }, (token) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': type,
  }));
  if (!uploaded.ok) throw new Stop(await beforeCreateFailure(uploaded, 'uploading an image'));
  return image;
}

/** The link a post carries: its stored call-to-action link if the wording shows it, else the first address. */
export function linkInPost(body: string, options: Record<string, unknown>): string | null {
  const cta = typeof options.ctaUrl === 'string' ? options.ctaUrl.trim() : '';
  if (/^https?:\/\//i.test(cta) && body.includes(cta)) return cta;
  const found = body.match(/https?:\/\/[^\s<>"]+/i)?.[0];
  return found ? found.replace(/[.,;:!?)\]]+$/, '') : null;
}

function articleFor(source: string, body: string, options: Record<string, unknown>): Record<string, string> {
  const brief = (options.brief ?? {}) as Record<string, unknown>;
  const title = [brief.eventName, brief.name, brief.title]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    ?.trim();
  const description = (body.split(/\n\s*\n/)[0] ?? '').split(source).join('').replace(/\s+/g, ' ').trim();
  return {
    source,
    title: (title ?? new URL(source).hostname.replace(/^www\./, '')).slice(0, TITLE_LIMIT),
    ...(description ? { description: description.slice(0, DESCRIPTION_LIMIT) } : {}),
  };
}

async function postContent(
  call: Call,
  fetchImpl: typeof fetch,
  input: SendInput,
  owner: string,
): Promise<Record<string, unknown> | null> {
  if (input.mediaUrls.length) {
    const images = await Promise.all(input.mediaUrls.map((url) => uploadImage(call, fetchImpl, input, owner, url)));
    return images.length === 1 ? { media: { id: images[0] } } : { multiImage: { images: images.map((id) => ({ id })) } };
  }
  const link = linkInPost(input.body, input.options);
  return link ? { article: articleFor(link, input.body, input.options) } : null;
}

async function createResult(response: Response): Promise<SendResult> {
  const { status } = response;
  if (status === 201) {
    const postId = response.headers.get('x-restli-id');
    if (!postId) return { status: 'uncertain', reason: 'LinkedIn accepted the request but did not name the post.' };
    return { status: 'sent', postId, postUrl: `https://www.linkedin.com/feed/update/${postId}` };
  }
  if (status === 403) return NOT_PERMITTED;
  // 429 is the only answer that says for certain nothing was made. A 409, or a
  // 5xx from a gateway in front of an accepted post, is left for a person to check.
  if (status === 429) return retry(`LinkedIn asked us to try again (${status}).`, response);
  if (status === 422) {
    const message = await platformMessage(response);
    return /duplicate/i.test(message)
      ? failed('duplicate', 'LinkedIn refused this as a copy of a post already on the page. Change the wording, then try again.')
      : failed('refused', `LinkedIn refused this post (422). ${message}`.trim());
  }
  if (status === 426) return failed('api_version', 'LinkedIn no longer accepts the version of its service that this app uses.');
  if (status >= 400 && status < 500 && status !== 408 && status !== 409) {
    return failed('refused', `LinkedIn refused this post (${status}). ${await platformMessage(response)}`.trim());
  }
  return { status: 'uncertain', reason: `LinkedIn answered ${status}, so the post may or may not be there.` };
}

export function createLinkedInSender(fetchImpl: typeof fetch = (...args) => fetch(...args)): PlatformSender {
  return {
    platform: 'linkedin',
    async send(input: SendInput): Promise<SendResult> {
      const owner = input.platformAccountId ?? '';
      if (!LINKEDIN_ORGANISATION_URN_PATTERN.test(owner)) {
        return { status: 'reconnect', reason: 'No LinkedIn company page is recorded for this connection.' };
      }
      if (!input.body.trim()) {
        return failed('no_content', 'This post has no words. Add the text, then try again.');
      }
      if (input.body.length > LINKEDIN_MAX_CHARS) {
        return failed('too_long', `LinkedIn posts can be up to ${LINKEDIN_MAX_CHARS} characters. Shorten it, then try again.`);
      }
      if (input.mediaUrls.length > LINKEDIN_MAX_IMAGES) {
        return failed('too_many_images', `LinkedIn posts can carry up to ${LINKEDIN_MAX_IMAGES} images.`);
      }

      const call = session(input, fetchImpl);
      let content: Record<string, unknown> | null;
      try {
        content = await postContent(call, fetchImpl, input, owner);
      } catch (error) {
        return error instanceof Stop ? error.result : retry('LinkedIn could not be reached while preparing the post.');
      }
      if (input.signal.aborted) return retry('Preparing the post took too long.');

      const post = {
        author: owner,
        commentary: toCommentary(input.body),
        visibility: 'PUBLIC',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
        ...(content ? { content } : {}),
      };
      try {
        const response = await call(`${LINKEDIN_API_BASE}/posts`, { method: 'POST', body: JSON.stringify(post) }, jsonHeaders);
        return await createResult(response);
      } catch (error) {
        // A Stop here comes from a 401, which means the post was not created.
        if (error instanceof Stop) return error.result;
        return { status: 'uncertain', reason: 'The answer from LinkedIn was lost, so the post may or may not be there.' };
      }
    },
  };
}

export const linkedInSender = createLinkedInSender();
