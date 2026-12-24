import { env } from "@/env";

/**
 * Where the management app connection may point. The API key is sent only to an
 * https address on the default port, with no sign-in details in it, whose origin
 * is allowed. The default origin is always allowed; extra origins come from the
 * optional MANAGEMENT_APP_ALLOWED_ORIGINS variable.
 */
export const DEFAULT_MANAGEMENT_APP_BASE_URL = "https://management.orangejelly.co.uk";

export const MANAGEMENT_BASE_URL_NOT_ALLOWED_MESSAGE =
  "That Base URL is not an allowed management app address. Use https://management.orangejelly.co.uk, or contact Cheers support to have another address added.";

export function allowedManagementOrigins(): Set<string> {
  const origins = new Set([new URL(DEFAULT_MANAGEMENT_APP_BASE_URL).origin]);
  for (const entry of (env.server.MANAGEMENT_APP_ALLOWED_ORIGINS ?? "").split(",")) {
    const candidate = parseSafeUrl(entry);
    if (candidate) origins.add(candidate.origin);
  }
  return origins;
}

/** The address to use (no trailing slash, query or fragment), or null when it is refused. */
export function checkManagementBaseUrl(value: string): { baseUrl: string; origin: string } | null {
  const url = parseSafeUrl(value);
  if (!url || url.search || url.hash || !allowedManagementOrigins().has(url.origin)) return null;
  return { baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, origin: url.origin };
}

function parseSafeUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    // url.port is "" for the https default.
    if (url.protocol !== "https:" || url.username || url.password || url.port !== "") return null;
    return url;
  } catch {
    return null;
  }
}
