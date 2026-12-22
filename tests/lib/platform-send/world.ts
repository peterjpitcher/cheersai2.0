import { vi } from 'vitest';

import type { PlatformSendDeps } from '@/lib/platform-send/deps';
import type { SendPlatform } from '@/lib/platform-send/model';
import type { SendInput, SendResult } from '@/lib/platform-send/senders';

import { InMemoryPlatformSendDb } from '../../helpers/in-memory-platform-send-db';

/**
 * One brand with LinkedIn switched on and connected, a fake clock and a fake
 * sender. Mocks only: nothing here reaches a platform or Supabase.
 */

export const ACCOUNT = '11111111-1111-4111-8111-111111111111';
export const OTHER_ACCOUNT = '22222222-2222-4222-8222-222222222222';
export const CONNECTION = '33333333-3333-4333-8333-333333333333';
export const PIN_CONNECTION = '44444444-4444-4444-8444-444444444444';
export const TOKEN = 'li-secret-access-token';
export const START = '2026-12-23T10:00:00.000Z';
export const DUE = '2026-12-23T09:59:00.000Z';

export function createWorld() {
  const db = new InMemoryPlatformSendDb();
  let current = Date.parse(START);
  const now = (): Date => new Date(current);
  db.clock = now;

  const send = vi.fn<(input: SendInput) => Promise<SendResult>>(async () => ({
    status: 'sent',
    postId: 'urn:li:share:1',
    postUrl: 'https://linkedin.example/1',
  }));
  const audit = vi.fn(async () => {});
  const getAccessToken = vi.fn(async () => TOKEN);
  const registered = new Set<SendPlatform>(['linkedin', 'pinterest']);

  db.seed('accounts', [
    { id: ACCOUNT, business_name: 'Orange Jelly', linkedin_enabled: true, billing_override: 'comped' },
    { id: OTHER_ACCOUNT, business_name: 'Other' },
  ]);
  db.seed('social_connections', [{ id: CONNECTION, account_id: ACCOUNT, provider: 'linkedin', status: 'active' }]);

  const deps: PlatformSendDeps = {
    db: db.client(),
    now,
    random: () => 0.5,
    getAccessToken,
    getSender: (platform) => (registered.has(platform) ? { platform, send } : undefined),
    audit,
  };

  let counter = 0;
  function addPost(
    options: {
      account?: string;
      platform?: string;
      status?: string;
      scheduledFor?: string | null;
      deletedAt?: string | null;
      body?: string | null;
      mediaIds?: string[];
    } = {},
  ): string {
    counter += 1;
    const id = `00000001-0000-4000-8000-${String(counter).padStart(12, '0')}`;
    db.seed('content_items', [
      {
        id,
        account_id: options.account ?? ACCOUNT,
        platform: options.platform ?? 'linkedin',
        status: options.status ?? 'scheduled',
        scheduled_for: options.scheduledFor === undefined ? DUE : options.scheduledFor,
        deleted_at: options.deletedAt ?? null,
      },
    ]);
    db.seed('content_variants', [
      {
        content_item_id: id,
        body: options.body === undefined ? 'We built a new website.' : options.body,
        media_ids: options.mediaIds ?? [],
      },
    ]);
    return id;
  }

  return {
    db,
    deps,
    send,
    audit,
    getAccessToken,
    registered,
    addPost,
    advance: (ms: number): void => {
      current += ms;
    },
    job: (contentItemId: string) => db.rows('platform_send_jobs').find((row) => row.content_item_id === contentItemId),
    item: (id: string) => db.rows('content_items').find((row) => row.id === id),
    notifications: () => db.rows('notifications'),
  };
}
