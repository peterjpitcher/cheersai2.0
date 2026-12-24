import { env } from "@/env";
import { getMetaGraphApiBase } from "@/lib/meta/graph";
import { redactMetaAccessTokens } from "@/lib/meta/redact";
import type { Provider } from "@/lib/connections/oauth";
import { toManagedPage, type ManagedPage } from "@/lib/connections/page-selection";
import { CONNECT_FINISH_MESSAGES } from "@/lib/connections/messages";
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('connections');

const SITE_URL = env.client.NEXT_PUBLIC_SITE_URL.replace(/\/$/, "");
const GRAPH_BASE = getMetaGraphApiBase();
const GRAPH_HOST = "graph.facebook.com";

/**
 * `/me/accounts` returns 25 Pages a request. Four requests cover 100 Pages,
 * far more than a venue owner manages, and bound the callback's time.
 */
const MAX_PAGE_LIST_REQUESTS = 4;

/** How long one sign-in call to Meta may take. */
export const META_SIGN_IN_TIMEOUT_MS = 10_000;

/** Every sign-in call to Meta: a read, with a time limit. A call that runs out of time throws. */
export async function metaGet(url: string): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(META_SIGN_IN_TIMEOUT_MS) });
  return { ok: response.ok, status: response.status, json: await safeJson(response) };
}

/** What posting needs. Anything else CheersAI asks for is optional, so declining it does not block. */
const REQUIRED_PERMISSIONS: Record<Provider, Array<{ permissions: string[]; message: string }>> = {
  facebook: [
    { permissions: ["pages_show_list", "pages_read_engagement"], message: CONNECT_FINISH_MESSAGES.missingPageList },
    { permissions: ["pages_manage_posts"], message: CONNECT_FINISH_MESSAGES.missingPagePosting },
  ],
  instagram: [
    { permissions: ["pages_show_list", "pages_read_engagement"], message: CONNECT_FINISH_MESSAGES.missingPageList },
    { permissions: ["instagram_basic", "instagram_content_publish"], message: CONNECT_FINISH_MESSAGES.missingInstagram },
  ],
};

/** A permission posting needs was not given. The message is owner-readable. */
/** True when this token can read the Instagram account's posting limit, as the sender does before posting. */
export async function canPublishToInstagram(igBusinessId: string, accessToken: string): Promise<boolean> {
  try {
    const params = new URLSearchParams({ fields: "config,quota_usage", access_token: accessToken });
    const { ok } = await metaGet(`${GRAPH_BASE}/${igBusinessId}/content_publishing_limit?${params.toString()}`);
    return ok;
  } catch (error) {
    logger.warn("Instagram posting limit could not be read", { reason: toLoggableError(error).message });
    return false;
  }
}

export class MissingPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingPermissionError";
  }
}

/** The permissions the person actually gave. Throws when Meta will not say. */
export async function fetchGrantedPermissions(userAccessToken: string): Promise<string[]> {
  const params = new URLSearchParams({ access_token: userAccessToken });
  const { ok, json } = await metaGet(`${GRAPH_BASE}/me/permissions?${params.toString()}`);
  if (!ok || !Array.isArray(json?.data)) {
    throw new Error(resolveGraphError(json));
  }
  return (json.data as Array<{ permission?: unknown; status?: unknown }>)
    .filter((entry) => entry.status === "granted" && typeof entry.permission === "string")
    .map((entry) => entry.permission as string);
}

/**
 * When a Page token stops working, as Meta reports it: null when it does not
 * expire, which is usual, and null when Meta cannot be asked, so that only a
 * real failure ever blocks posting. Throws when Meta says the token is not valid.
 */
export async function readPageTokenExpiry(pageAccessToken: string): Promise<string | null> {
  let data: { is_valid?: unknown; expires_at?: unknown } | undefined;
  try {
    const params = new URLSearchParams({
      input_token: pageAccessToken,
      access_token: `${env.client.NEXT_PUBLIC_FACEBOOK_APP_ID}|${env.server.FACEBOOK_APP_SECRET}`,
    });
    const { ok, json } = await metaGet(`${GRAPH_BASE}/debug_token?${params.toString()}`);
    if (!ok) throw new Error(resolveGraphError(json));
    data = json?.data as typeof data;
  } catch (error) {
    logger.warn("could not read when the Page token expires", { detail: redactMetaAccessTokens(toLoggableError(error).message) });
    return null;
  }
  if (data?.is_valid === false) {
    throw new Error("Meta says the new Page token is not valid");
  }
  const expiresAt = Number(data?.expires_at ?? 0);
  return Number.isFinite(expiresAt) && expiresAt > 0 ? new Date(expiresAt * 1000).toISOString() : null;
}

export interface ProviderTokenExchange {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: string | null;
  displayName?: string | null;
  metadata?: Record<string, unknown> | null;
  /**
   * App-scoped Meta user id of the person who connected. Meta sends it to the
   * data-deletion and deauthorise callbacks; storing it is what lets those
   * callbacks find this connection. Null when the lookup failed.
   */
  metaUserId?: string | null;
}

/** What the login itself yields, before a Page is chosen. Server only. */
export interface MetaUserAuth {
  /** Long-lived Meta user token. Never log it. */
  userAccessToken: string;
  /** What the person allowed. */
  grantedScopes: string[];
  /** When the user token expires. The Page token has its own expiry, asked for separately. */
  expiresAt: string | null;
  metaUserId: string | null;
}

/**
 * Swaps the OAuth code for a Meta user token (long-lived when Meta allows it)
 * and reads the Meta user id. Page selection happens separately.
 */
export async function exchangeCodeForUserToken(provider: Provider, code: string): Promise<MetaUserAuth> {
  const redirectUri = `${SITE_URL}/api/oauth/${provider}/callback`;
  const params = new URLSearchParams({
    client_id: env.client.NEXT_PUBLIC_FACEBOOK_APP_ID,
    client_secret: env.server.FACEBOOK_APP_SECRET,
    redirect_uri: redirectUri,
    code,
  });

  const short = await metaGet(`${GRAPH_BASE}/oauth/access_token?${params.toString()}`);

  if (!short.ok) {
    throw new Error(resolveGraphError(short.json));
  }

  const shortToken = typeof short.json?.access_token === "string" ? short.json.access_token : null;

  if (!shortToken) {
    throw new Error("Facebook token exchange failed: missing access token");
  }

  // A Page token made from a short-lived user token dies within hours, so a
  // failed upgrade fails the sign-in.
  const longLived = await exchangeLongLivedFacebookToken(shortToken);
  const userAccessToken = longLived.accessToken;

  const grantedScopes = await fetchGrantedPermissions(userAccessToken);
  const missing = REQUIRED_PERMISSIONS[provider].find(({ permissions }) =>
    permissions.some((permission) => !grantedScopes.includes(permission)),
  );
  if (missing) {
    throw new MissingPermissionError(missing.message);
  }

  return {
    userAccessToken,
    grantedScopes,
    expiresAt: longLived.expiresIn ? toIsoExpiry(longLived.expiresIn) : null,
    metaUserId: await fetchMetaUserId(userAccessToken),
  };
}

/**
 * The connection to store for a chosen Page: the Page token plus the ids
 * publishing reads (Facebook: pageId; Instagram: igBusinessId and pageId).
 * Throws with an owner-readable message when the Page cannot be used.
 */
export function buildPageConnection(
  provider: Provider,
  page: ManagedPage,
  auth: Pick<MetaUserAuth, "metaUserId">,
): ProviderTokenExchange {
  if (provider === "facebook") {
    if (!page.accessToken) {
      throw new Error(CONNECT_FINISH_MESSAGES.noFacebookPostPermission);
    }

    const metadata: Record<string, unknown> = { pageId: page.id };
    if (page.instagram) {
      metadata.igBusinessId = page.instagram.id;
    }

    return {
      accessToken: page.accessToken,
      refreshToken: null,
      expiresAt: null,
      displayName: page.name,
      metadata,
      metaUserId: auth.metaUserId,
    };
  }

  const instagram = page.instagram;
  if (!instagram) {
    throw new Error(CONNECT_FINISH_MESSAGES.noInstagramAccount);
  }
  if (!page.accessToken) {
    throw new Error(CONNECT_FINISH_MESSAGES.noInstagramPostPermission);
  }

  const metadata: Record<string, unknown> = { pageId: page.id, igBusinessId: instagram.id };
  if (instagram.username) {
    metadata.instagramUsername = instagram.username;
  }

  return {
    accessToken: page.accessToken,
    refreshToken: null,
    expiresAt: null,
    displayName: instagram.username ?? instagram.name ?? page.name,
    metadata,
    metaUserId: auth.metaUserId,
  };
}

async function exchangeLongLivedFacebookToken(shortToken: string) {
  const longParams = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: env.client.NEXT_PUBLIC_FACEBOOK_APP_ID,
    client_secret: env.server.FACEBOOK_APP_SECRET,
    fb_exchange_token: shortToken,
  });

  const { ok, json } = await metaGet(`${GRAPH_BASE}/oauth/access_token?${longParams.toString()}`);

  if (!ok) {
    throw new Error(resolveGraphError(json));
  }

  const accessToken = getString(json?.access_token);
  if (!accessToken) {
    throw new Error("Long-lived token exchange failed");
  }

  return {
    accessToken,
    expiresIn: normaliseExpires(json?.expires_in),
  };
}

/**
 * The app-scoped id of the person who connected. Never fails the connection:
 * a missing id only means a later Meta deletion request cannot be matched
 * automatically (it is then handled by hand from the request log).
 */
export async function fetchMetaUserId(userAccessToken: string): Promise<string | null> {
  try {
    const params = new URLSearchParams({ access_token: userAccessToken, fields: "id" });
    const { ok, json } = await metaGet(`${GRAPH_BASE}/me?${params.toString()}`);
    return ok ? getString((json as { id?: unknown } | null)?.id) : null;
  } catch (error) {
    logger.warn("could not read the Meta user id", { detail: redactMetaAccessTokens(toLoggableError(error).message) });
    return null;
  }
}

/**
 * Every Page the person manages, with its token, their tasks on it and any
 * linked Instagram professional account. Follows Meta's paging (Graph host
 * only) up to MAX_PAGE_LIST_REQUESTS requests.
 */
export async function fetchManagedPages(userAccessToken: string): Promise<ManagedPage[]> {
  const params = new URLSearchParams({
    access_token: userAccessToken,
    fields: "id,name,access_token,tasks,instagram_business_account{id,username,name}",
  });

  const pages: ManagedPage[] = [];
  const seen = new Set<string>();
  let url: string | null = `${GRAPH_BASE}/me/accounts?${params.toString()}`;

  for (let request = 0; url && request < MAX_PAGE_LIST_REQUESTS; request += 1) {
    const { ok, json } = await metaGet(url);

    if (!ok) {
      throw new Error(resolveGraphError(json));
    }

    const data: unknown[] = Array.isArray(json?.data) ? json.data : [];
    for (const raw of data) {
      const page = toManagedPage(raw);
      if (page && !seen.has(page.id)) {
        seen.add(page.id);
        pages.push(page);
      }
    }

    url = nextGraphPageUrl(json);
  }

  return pages;
}

/** Meta's `paging.next`, only when it points back at the Graph API over https. */
function nextGraphPageUrl(payload: unknown): string | null {
  const next = (payload as { paging?: { next?: unknown } } | null)?.paging?.next;
  if (typeof next !== "string") {
    return null;
  }
  try {
    const parsed = new URL(next);
    return parsed.protocol === "https:" && parsed.hostname === GRAPH_HOST ? parsed.toString() : null;
  } catch {
    return null;
  }
}

async function safeJson(response: Response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Meta's error as text, with any access token it echoes removed (it is logged and shown). */
function resolveGraphError(payload: unknown) {
  if (payload && typeof payload === "object" && "error" in payload) {
    const err = (payload as { error: { message?: string; type?: string; code?: number } }).error;
    const message = err?.message ?? "Unknown Graph API error";
    const type = err?.type ? `${err.type}: ` : "";
    const code = err?.code ? ` (code ${err.code})` : "";
    return redactMetaAccessTokens(`${type}${message}${code}`);
  }
  return "Facebook token exchange failed";
}

function getString(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return null;
}

function normaliseExpires(input: unknown): number | null {
  const expiresIn = Number(input ?? 0);
  return Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : null;
}

function toIsoExpiry(expiresInSeconds: number) {
  return new Date(Date.now() + expiresInSeconds * 1000).toISOString();
}
