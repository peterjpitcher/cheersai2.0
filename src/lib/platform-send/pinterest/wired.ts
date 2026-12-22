/**
 * The pin sender joined to the database: what senders.ts registers. One base
 * URL serves both the token refresh and the pin call, because sandbox tokens do
 * not work on the production host or the other way round. Server only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { readPinterestDefaultBoardId } from '@/lib/connections/pinterest-persist';
import { getPinterestAccessToken } from '@/lib/connections/pinterest-token';
import { createPinterestSender } from '@/lib/platform-send/pinterest/sender';
import type { PlatformSender } from '@/lib/platform-send/senders';

export function createWiredPinterestSender({
  db,
  clientId,
  clientSecret,
  apiBaseUrl,
}: {
  /** Service-role client. */
  db: SupabaseClient;
  clientId: string;
  clientSecret: string;
  apiBaseUrl?: string;
}): PlatformSender {
  return createPinterestSender({
    apiBaseUrl,
    refreshAccessToken: (accountId) =>
      getPinterestAccessToken(db, accountId, {
        client: { clientId, clientSecret, apiBaseUrl },
        forceRefresh: true,
      }),
    getDefaultBoardId: (accountId, connectionId) => readPinterestDefaultBoardId(db, accountId, connectionId),
  });
}
