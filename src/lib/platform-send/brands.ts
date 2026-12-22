/**
 * Which brands the platform-send cron works for, and the checks repeated before
 * each send. Server only; service-role client.
 *
 * A post is sent only when both hold: the brand's switch for that platform
 * (accounts.linkedin_enabled or accounts.pinterest_enabled) and an ACTIVE
 * connection for it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { SEND_PLATFORMS, type SendPlatform } from '@/lib/platform-send/model';

export interface PlatformSendBrand {
  accountId: string;
  /** Platforms that are switched on and connected: the ones new jobs are made for. */
  eligible: SendPlatform[];
}

const SWITCH_COLUMNS: Record<SendPlatform, 'linkedin_enabled' | 'pinterest_enabled'> = {
  linkedin: 'linkedin_enabled',
  pinterest: 'pinterest_enabled',
};

/** Jobs that still need the cron, whatever the brand's switches now say. */
const OPEN_STATES = ['pending', 'sending', 'held'];

/**
 * Brands with a switch on, or with unfinished jobs (so that switching off or
 * disconnecting is reported on the post rather than leaving it waiting for
 * ever). Finding them is the one deliberately cross-brand read; everything
 * after it is scoped by account_id.
 */
export async function listPlatformSendBrands(db: SupabaseClient): Promise<PlatformSendBrand[]> {
  const switchedOn = new Map<SendPlatform, Set<string>>();
  for (const platform of SEND_PLATFORMS) {
    const { data, error } = await db.from('accounts').select('id').eq(SWITCH_COLUMNS[platform], true);
    if (error) throw new Error(`Platform brands: accounts lookup failed: ${error.message}`);
    switchedOn.set(platform, new Set(((data ?? []) as Array<{ id: string }>).map((row) => row.id)));
  }

  const { data: jobs, error: jobsError } = await db
    .from('platform_send_jobs')
    .select('account_id')
    .in('state', OPEN_STATES)
    .limit(1000);
  if (jobsError) throw new Error(`Platform brands: jobs lookup failed: ${jobsError.message}`);

  const ids = [
    ...new Set([
      ...[...switchedOn.values()].flatMap((set) => [...set]),
      ...((jobs ?? []) as Array<{ account_id: string }>).map((row) => row.account_id),
    ]),
  ];
  if (!ids.length) return [];

  const { data: connections, error: connectionsError } = await db
    .from('social_connections')
    .select('account_id, provider')
    .in('provider', [...SEND_PLATFORMS])
    .eq('status', 'active')
    .in('account_id', ids);
  if (connectionsError) throw new Error(`Platform brands: connection lookup failed: ${connectionsError.message}`);
  const active = new Set(
    ((connections ?? []) as Array<{ account_id: string; provider: string }>).map((row) => `${row.account_id}:${row.provider}`),
  );

  return ids.map((accountId) => ({
    accountId,
    eligible: SEND_PLATFORMS.filter(
      (platform) => switchedOn.get(platform)?.has(accountId) && active.has(`${accountId}:${platform}`),
    ),
  }));
}

export type PlatformCheck =
  | { ok: true; connectionId: string; platformAccountId: string | null }
  | { ok: false; reason: 'switched_off' | 'connection_missing' | 'lookup_failed' };

/** The switch and the connection for one brand and platform, read again just before a send. */
export async function checkPlatformBrand(db: SupabaseClient, accountId: string, platform: SendPlatform): Promise<PlatformCheck> {
  const column = SWITCH_COLUMNS[platform];
  const { data: account, error: accountError } = await db
    .from('accounts')
    .select(`id, ${column}`)
    .eq('id', accountId)
    .maybeSingle<Record<string, unknown>>();
  if (accountError) return { ok: false, reason: 'lookup_failed' };
  if (!account || account[column] !== true) return { ok: false, reason: 'switched_off' };

  const { data: connection, error: connectionError } = await db
    .from('social_connections')
    .select('id, status, platform_account_id')
    .eq('account_id', accountId)
    .eq('provider', platform)
    .maybeSingle<{ id: string; status: string; platform_account_id: string | null }>();
  if (connectionError) return { ok: false, reason: 'lookup_failed' };
  if (!connection || connection.status !== 'active') return { ok: false, reason: 'connection_missing' };
  return { ok: true, connectionId: connection.id, platformAccountId: connection.platform_account_id ?? null };
}
