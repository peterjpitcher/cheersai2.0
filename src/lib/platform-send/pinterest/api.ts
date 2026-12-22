/**
 * The Pinterest API v5 calls CheersAI makes: the signed-in account, its boards,
 * and creating or deleting a pin. Server only. Field names and limits follow
 * Pinterest's OpenAPI description (github.com/pinterest/api-description,
 * v5/openapi.yaml, read 22 December 2026).
 *
 * Nothing here logs a token. An error carries the HTTP status and Pinterest's
 * numeric code; Pinterest's own wording is kept in `detail` for classification
 * only and is never put in the error message or shown to anyone.
 */

import { PINTEREST_ID_PATTERN } from '@/lib/publishing/pin';

/** The production host. Pass `apiBaseUrl` to use another one. */
export const PINTEREST_API_BASE_URL = 'https://api.pinterest.com/v5';
/**
 * The sandbox host. Tokens do not cross between the two hosts, so a switch must
 * cover sign-in token calls as well as API calls, and brands must reconnect.
 */
export const PINTEREST_SANDBOX_API_BASE_URL = 'https://api-sandbox.pinterest.com/v5';

export const PINTEREST_HTTP_TIMEOUT_MS = 10_000;

const BOARD_PAGE_SIZE = 250;
export const PINTEREST_MAX_BOARDS = 500;
/** The sandbox can answer with empty pages that still carry a bookmark. */
const MAX_BOARD_PAGES = 20;

export { PINTEREST_ID_PATTERN };

export class PinterestApiError extends Error {
  constructor(
    /** Null when no answer arrived (timeout or network failure). */
    public readonly status: number | null,
    public readonly code: number | null,
    /** Pinterest's own message. Never log or show it. */
    public readonly detail: string,
    /** Seconds until the rate limit resets, when Pinterest said. */
    public readonly resetSeconds: number | null = null,
  ) {
    super(`Pinterest API (HTTP ${status ?? 'none'}, code ${code ?? 'none'})`);
    this.name = 'PinterestApiError';
  }
}

export interface PinterestCallOptions {
  apiBaseUrl?: string;
  signal?: AbortSignal;
}

interface RequestOptions extends PinterestCallOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
}

async function pinterestRequest(
  path: string,
  accessToken: string,
  { method = 'GET', body, apiBaseUrl = PINTEREST_API_BASE_URL, signal }: RequestOptions = {},
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const timeout = AbortSignal.timeout(PINTEREST_HTTP_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new PinterestApiError(null, null, '');
  }

  let json: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
  } catch {
    // An empty or unreadable body (a 204 has none).
  }

  if (!response.ok) {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    throw new PinterestApiError(
      response.status,
      typeof json?.code === 'number' ? json.code : null,
      typeof json?.message === 'string' ? json.message : '',
      Number.isFinite(reset) && reset > 0 ? Math.ceil(reset) : null,
    );
  }
  return { status: response.status, json };
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

export interface PinterestAccount {
  id: string | null;
  username: string;
  /** PINNER or BUSINESS. */
  accountType: string | null;
}

export async function getPinterestUserAccount(
  accessToken: string,
  options: PinterestCallOptions = {},
): Promise<PinterestAccount> {
  const { status, json } = await pinterestRequest('/user_account', accessToken, options);
  const username = text(json?.username);
  if (!username) throw new PinterestApiError(status, null, 'no username in the answer');
  return { id: text(json?.id), username, accountType: text(json?.account_type) };
}

export interface PinterestBoard {
  id: string;
  name: string;
  privacy: string | null;
}

/**
 * The boards a pin can go on. Secret boards are left out: writing to them needs
 * scopes CheersAI does not ask for.
 */
export async function listPinterestBoards(
  accessToken: string,
  options: PinterestCallOptions = {},
): Promise<{ boards: PinterestBoard[]; incomplete: boolean }> {
  const boards: PinterestBoard[] = [];
  let bookmark: string | null = null;

  for (let page = 0; page < MAX_BOARD_PAGES; page += 1) {
    const query = new URLSearchParams({ page_size: String(BOARD_PAGE_SIZE) });
    if (bookmark) query.set('bookmark', bookmark);
    const { status, json } = await pinterestRequest(`/boards?${query.toString()}`, accessToken, options);
    if (!Array.isArray(json?.items)) throw new PinterestApiError(status, null, 'no items in the answer');

    for (const item of json.items as unknown[]) {
      const board = (item ?? {}) as Record<string, unknown>;
      const id = text(board.id);
      const name = text(board.name);
      const privacy = text(board.privacy);
      if (!id || !PINTEREST_ID_PATTERN.test(id) || !name || privacy === 'SECRET') continue;
      if (boards.length >= PINTEREST_MAX_BOARDS) return { boards, incomplete: true };
      boards.push({ id, name, privacy });
    }

    bookmark = text(json.bookmark);
    if (!bookmark) return { boards, incomplete: false };
  }
  return { boards, incomplete: true };
}

export interface PinterestPinInput {
  boardId: string;
  imageUrl: string;
  title?: string;
  description?: string;
  link?: string;
  altText?: string;
}

/**
 * Creates an image pin. Pinterest fetches the image from `imageUrl`. The id is
 * null when the answer was a success but named no pin: the pin may exist.
 */
export async function createPinterestPin(
  accessToken: string,
  pin: PinterestPinInput,
  options: PinterestCallOptions = {},
): Promise<{ id: string | null }> {
  const { json } = await pinterestRequest('/pins', accessToken, {
    ...options,
    method: 'POST',
    body: {
      board_id: pin.boardId,
      ...(pin.title ? { title: pin.title } : {}),
      ...(pin.description ? { description: pin.description } : {}),
      ...(pin.link ? { link: pin.link } : {}),
      ...(pin.altText ? { alt_text: pin.altText } : {}),
      media_source: { source_type: 'image_url', url: pin.imageUrl },
    },
  });
  const id = text(json?.id);
  return { id: id && PINTEREST_ID_PATTERN.test(id) ? id : null };
}

export async function deletePinterestPin(
  accessToken: string,
  pinId: string,
  options: PinterestCallOptions = {},
): Promise<void> {
  if (!PINTEREST_ID_PATTERN.test(pinId)) throw new PinterestApiError(null, null, 'not a pin id');
  await pinterestRequest(`/pins/${pinId}`, accessToken, { ...options, method: 'DELETE' });
}
