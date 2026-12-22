/**
 * The Pinterest app's settings, read when used and never at import. One base URL
 * serves sign-in, API calls, refreshes and sending: sandbox and production
 * tokens do not cross. Server only.
 */

import { env } from '@/env';
import type { PinterestClient } from '@/lib/connections/pinterest-oauth';
import { PINTEREST_API_BASE_URL } from '@/lib/platform-send/pinterest/api';

export function pinterestApiBaseUrl(): string {
  return env.server.PINTEREST_API_BASE_URL?.replace(/\/$/, '') || PINTEREST_API_BASE_URL;
}

export function pinterestClient(): PinterestClient {
  return {
    clientId: env.server.PINTEREST_CLIENT_ID,
    clientSecret: env.server.PINTEREST_CLIENT_SECRET,
    apiBaseUrl: pinterestApiBaseUrl(),
  };
}

export function isPinterestConfigured(): boolean {
  return Boolean(env.server.PINTEREST_CLIENT_ID && env.server.PINTEREST_CLIENT_SECRET);
}
