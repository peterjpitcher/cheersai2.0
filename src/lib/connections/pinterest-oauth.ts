/**
 * Pinterest OAuth: the consent URL, the code exchange and the refresh grant.
 * Server only. Follows
 * https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/
 * (read 22 December 2026). Refresh tokens are continuous: each refresh returns
 * a new one, which must be stored in place of the old.
 *
 * The client id, secret and site URL are passed in; this module reads no
 * environment. Nothing here logs or throws a token, a code or the secret:
 * errors carry the HTTP status and Pinterest's numeric code only.
 */

import { PINTEREST_PROVIDER, PINTEREST_SCOPES } from '@/lib/connections/pinterest-messages';
import { PINTEREST_API_BASE_URL, PINTEREST_HTTP_TIMEOUT_MS } from '@/lib/platform-send/pinterest/api';

const PINTEREST_AUTH_URL = 'https://www.pinterest.com/oauth/';

export interface PinterestClient {
  clientId: string;
  clientSecret: string;
  /** Set for the sandbox: its tokens come from its own host. */
  apiBaseUrl?: string;
}

/** The callback to register with Pinterest: /api/oauth/pinterest/callback on this site. */
export function pinterestRedirectUri(siteUrl: string): string {
  return `${siteUrl.replace(/\/$/, '')}/api/oauth/${PINTEREST_PROVIDER}/callback`;
}

export function buildPinterestOAuthUrl({
  clientId,
  siteUrl,
  state,
}: {
  clientId: string;
  siteUrl: string;
  state: string;
}): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: pinterestRedirectUri(siteUrl),
    response_type: 'code',
    scope: PINTEREST_SCOPES.join(','),
    state,
  });
  return `${PINTEREST_AUTH_URL}?${params.toString()}`;
}

/**
 * - invalid_grant: the code or refresh token was refused (HTTP 400)
 * - rejected: our app was refused (for example a wrong client secret)
 * - unavailable: timeout, network failure, 429 or 5xx: worth trying again
 */
export type PinterestTokenFailure = 'invalid_grant' | 'rejected' | 'unavailable';

export class PinterestTokenError extends Error {
  constructor(
    public readonly kind: PinterestTokenFailure,
    public readonly status: number | null,
    public readonly code: number | null,
  ) {
    super(`Pinterest token endpoint: ${kind} (HTTP ${status ?? 'none'}, code ${code ?? 'none'})`);
    this.name = 'PinterestTokenError';
  }
}

export interface PinterestTokens {
  /** Never log it. */
  accessToken: string;
  /** Never log it. */
  refreshToken: string | null;
  /** ISO time the access token stops working. */
  expiresAt: string;
  /** ISO time the refresh token stops working; null when Pinterest did not say. */
  refreshTokenExpiresAt: string | null;
  scopes: string[];
}

export async function exchangePinterestCode(
  code: string,
  { siteUrl, ...client }: PinterestClient & { siteUrl: string },
): Promise<PinterestTokens> {
  return requestTokens(client, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: pinterestRedirectUri(siteUrl),
    // Only read by Pinterest for apps made before 25 September 2025.
    continuous_refresh: 'true',
  });
}

export async function refreshPinterestAccessToken(
  refreshToken: string,
  client: PinterestClient,
): Promise<PinterestTokens> {
  return requestTokens(client, { grant_type: 'refresh_token', refresh_token: refreshToken });
}

async function requestTokens(
  { clientId, clientSecret, apiBaseUrl = PINTEREST_API_BASE_URL }: PinterestClient,
  grant: Record<string, string>,
): Promise<PinterestTokens> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(grant),
      signal: AbortSignal.timeout(PINTEREST_HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new PinterestTokenError('unavailable', null, null);
  }

  let json: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
  } catch {
    // Unreadable body.
  }

  if (!response.ok) {
    const code = typeof json?.code === 'number' ? json.code : null;
    const kind: PinterestTokenFailure =
      response.status >= 500 || response.status === 429
        ? 'unavailable'
        : response.status === 400
          ? 'invalid_grant'
          : 'rejected';
    throw new PinterestTokenError(kind, response.status, code);
  }

  const accessToken = readString(json?.access_token);
  if (!accessToken) throw new PinterestTokenError('rejected', response.status, null);

  // A missing expires_in counts as already expired, so the next use refreshes.
  const lifetime = positive(json?.expires_in) ?? 0;
  const refreshAt = positive(json?.refresh_token_expires_at);
  const refreshIn = positive(json?.refresh_token_expires_in);
  const refreshExpiresMs = refreshAt ? refreshAt * 1000 : refreshIn ? Date.now() + refreshIn * 1000 : null;

  return {
    accessToken,
    refreshToken: readString(json?.refresh_token),
    expiresAt: new Date(Date.now() + lifetime * 1000).toISOString(),
    refreshTokenExpiresAt: refreshExpiresMs ? new Date(refreshExpiresMs).toISOString() : null,
    scopes: (readString(json?.scope) ?? '').split(/[\s,]+/).filter(Boolean),
  };
}

const readString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

function positive(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}
