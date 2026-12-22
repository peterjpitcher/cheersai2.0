/**
 * What the LinkedIn and Pinterest sender needs from the outside world, passed
 * in so tests can supply fakes. Server only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { ReconnectNeededError } from '@/lib/platform-send/errors';
import type { SendPlatform } from '@/lib/platform-send/model';
import type { PlatformSender } from '@/lib/platform-send/senders';
import { PLATFORM_LABELS } from '@/lib/platforms/registry';
import type { logPublishAuditEvent } from '@/lib/publishing/audit';

export interface TokenContext {
  accountId: string;
  platform: SendPlatform;
  /** The platform refused the current token: renew it whatever its expiry says. */
  forceRefresh?: boolean;
}

export interface PlatformSendDeps {
  /** Service-role client. Every query is scoped by account_id. */
  db: SupabaseClient;
  now: () => Date;
  /** 0 to 1, for backoff jitter. */
  random: () => number;
  /**
   * The decrypted access token of a connection that has already been checked
   * against its brand. Throws ReconnectNeededError when only a person can fix it.
   */
  getAccessToken: (connectionId: string, context?: TokenContext) => Promise<string>;
  getSender: (platform: SendPlatform) => PlatformSender | undefined;
  audit: typeof logPublishAuditEvent;
}

/** The real dependencies, imported lazily so this file stays cheap to import in tests. */
export async function defaultPlatformSendDeps(): Promise<PlatformSendDeps> {
  const [
    { createServiceSupabaseClient },
    { getDecryptedToken },
    { getPlatformSender },
    { logPublishAuditEvent },
    { getLinkedInAccessToken },
    { getPinterestAccessToken },
    { pinterestClient, pinterestApiBaseUrl },
  ] = await Promise.all([
    import('@/lib/supabase/service'),
    import('@/lib/providers/token-helpers'),
    import('@/lib/platform-send/senders'),
    import('@/lib/publishing/audit'),
    import('@/lib/connections/linkedin-token'),
    import('@/lib/connections/pinterest-token'),
    import('@/lib/connections/pinterest-config'),
  ]);
  const db = createServiceSupabaseClient();
  return {
    db,
    now: () => new Date(),
    random: Math.random,
    getAccessToken: async (connectionId, context) => {
      // LinkedIn and Pinterest tokens expire, so each is read (and renewed) through its own helper.
      if (context?.platform !== 'linkedin' && context?.platform !== 'pinterest') {
        return getDecryptedToken(connectionId, 'access');
      }
      const { accountId, forceRefresh } = context;
      const token =
        context.platform === 'linkedin'
          ? await getLinkedInAccessToken(db, accountId, { forceRefresh })
          : await getPinterestAccessToken(db, accountId, { client: pinterestClient(), forceRefresh });
      if (token.ok) return token.accessToken;
      if (token.reason === 'try_again') {
        throw new Error(`The ${PLATFORM_LABELS[context.platform]} sign-in could not be renewed just now.`);
      }
      throw new ReconnectNeededError();
    },
    getSender: (platform) => getPlatformSender(platform, { db, pinterestApiBaseUrl: pinterestApiBaseUrl() }),
    audit: logPublishAuditEvent,
  };
}
