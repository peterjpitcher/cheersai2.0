/**
 * LinkedIn's three-legged OAuth: the consent URL, the code exchange and the
 * refresh grant. Server only.
 * https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
 *
 * Nothing here logs or throws a token, a code or the client secret.
 */

import { env } from '@/env';
import { LINKEDIN_PROVIDER, LINKEDIN_SCOPES } from '@/lib/connections/linkedin-messages';
import { LINKEDIN_HTTP_TIMEOUT_MS } from '@/lib/platform-send/linkedin/http';

const AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';

export function isLinkedInConfigured(): boolean {
  return Boolean(env.server.LINKEDIN_CLIENT_ID && env.server.LINKEDIN_CLIENT_SECRET);
}

/** The callback registered on the LinkedIn app. */
export function linkedInRedirectUri(): string {
  return `${env.client.NEXT_PUBLIC_SITE_URL.replace(/\/$/, '')}/api/oauth/${LINKEDIN_PROVIDER}/callback`;
}

export function buildLinkedInOAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: env.server.LINKEDIN_CLIENT_ID,
    redirect_uri: linkedInRedirectUri(),
    scope: LINKEDIN_SCOPES.join(' '),
    state,
  });
  // LinkedIn asks for spaces between scopes as %20; a literal + is already %2B.
  return `${AUTH_URL}?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * - refused: the code or refresh token is no longer good
 * - rejected: LinkedIn refused for another reason (for example a wrong client secret)
 * - unavailable: timeout, network failure, 429 or 5xx: worth trying again
 */
export type LinkedInTokenFailure = 'refused' | 'rejected' | 'unavailable';

export class LinkedInTokenError extends Error {
  constructor(
    public readonly kind: LinkedInTokenFailure,
    public readonly status: number | null,
    /** LinkedIn's short error code; never its description. */
    public readonly oauthError: string | null,
  ) {
    super(`LinkedIn token endpoint: ${kind} (HTTP ${status ?? 'none'}, ${oauthError ?? 'no error code'})`);
    this.name = 'LinkedInTokenError';
  }
}

export interface LinkedInTokens {
  /** Never log it. */
  accessToken: string;
  /** Only some apps are given one. Never log it. */
  refreshToken: string | null;
  expiresAt: string;
  refreshTokenExpiresAt: string | null;
  scopes: string[];
}

export async function exchangeLinkedInCode(code: string): Promise<LinkedInTokens> {
  return requestTokens({ grant_type: 'authorization_code', code, redirect_uri: linkedInRedirectUri() });
}

export async function refreshLinkedInToken(refreshToken: string): Promise<LinkedInTokens> {
  return requestTokens({ grant_type: 'refresh_token', refresh_token: refreshToken });
}

async function requestTokens(grant: Record<string, string>): Promise<LinkedInTokens> {
  const body = new URLSearchParams({
    ...grant,
    client_id: env.server.LINKEDIN_CLIENT_ID,
    client_secret: env.server.LINKEDIN_CLIENT_SECRET,
  });

  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new LinkedInTokenError('unavailable', null, null);
  }

  let json: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
  } catch {
    json = null;
  }

  if (!response.ok) {
    const oauthError = typeof json?.error === 'string' && /^[a-z_]{1,40}$/.test(json.error) ? json.error : null;
    if (response.status >= 500 || response.status === 429) {
      throw new LinkedInTokenError('unavailable', response.status, oauthError);
    }
    const refused = oauthError === 'invalid_grant' || oauthError === 'invalid_request';
    throw new LinkedInTokenError(refused ? 'refused' : 'rejected', response.status, oauthError);
  }

  const accessToken = readString(json?.access_token);
  if (!accessToken) throw new LinkedInTokenError('rejected', response.status, 'missing_access_token');
  const scope = readString(json?.scope);

  return {
    accessToken,
    refreshToken: readString(json?.refresh_token),
    // A missing lifetime is treated as already expired.
    expiresAt: expiryFrom(json?.expires_in) ?? new Date().toISOString(),
    refreshTokenExpiresAt: expiryFrom(json?.refresh_token_expires_in),
    scopes: scope ? scope.split(/[\s,]+/).filter(Boolean) : [],
  };
}

function expiryFrom(value: unknown): string | null {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}
