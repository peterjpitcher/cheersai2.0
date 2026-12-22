/**
 * What the LinkedIn and Pinterest sender needs from the outside world, passed
 * in so tests can supply fakes. Server only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import type { SendPlatform } from '@/lib/platform-send/model';
import type { PlatformSender } from '@/lib/platform-send/senders';
import type { logPublishAuditEvent } from '@/lib/publishing/audit';

export interface PlatformSendDeps {
  /** Service-role client. Every query is scoped by account_id. */
  db: SupabaseClient;
  now: () => Date;
  /** 0 to 1, for backoff jitter. */
  random: () => number;
  /** The decrypted access token of a connection that has already been checked against its brand. */
  getAccessToken: (connectionId: string) => Promise<string>;
  getSender: (platform: SendPlatform) => PlatformSender | undefined;
  audit: typeof logPublishAuditEvent;
}

/** The real dependencies, imported lazily so this file stays cheap to import in tests. */
export async function defaultPlatformSendDeps(): Promise<PlatformSendDeps> {
  const [{ createServiceSupabaseClient }, { getDecryptedToken }, { getPlatformSender }, { logPublishAuditEvent }] =
    await Promise.all([
      import('@/lib/supabase/service'),
      import('@/lib/providers/token-helpers'),
      import('@/lib/platform-send/senders'),
      import('@/lib/publishing/audit'),
    ]);
  return {
    db: createServiceSupabaseClient(),
    now: () => new Date(),
    random: Math.random,
    getAccessToken: (connectionId) => getDecryptedToken(connectionId, 'access'),
    getSender: getPlatformSender,
    audit: logPublishAuditEvent,
  };
}
