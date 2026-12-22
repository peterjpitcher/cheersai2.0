/**
 * The pin sender joined to the database: what senders.ts registers. The base
 * URL must be the one the tokens came from, because sandbox tokens do not work
 * on the production host or the other way round. Server only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { readPinterestDefaultBoardId } from '@/lib/connections/pinterest-persist';
import { createPinterestSender } from '@/lib/platform-send/pinterest/sender';
import type { PlatformSender } from '@/lib/platform-send/senders';

export function createWiredPinterestSender({
  db,
  apiBaseUrl,
}: {
  /** Service-role client. */
  db: SupabaseClient;
  apiBaseUrl?: string;
}): PlatformSender {
  return createPinterestSender({
    apiBaseUrl,
    getDefaultBoardId: (accountId, connectionId) => readPinterestDefaultBoardId(db, accountId, connectionId),
  });
}
