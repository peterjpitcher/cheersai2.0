/**
 * The daily check raises "about to run out" notices; the owner emails send one
 * message for each date a sign-in runs out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendEmail } from '@/lib/email/resend';
import { AD_ACCOUNT_RESOURCE } from '@/lib/notifications/expiry-alerts';
import { insertNotification } from '@/lib/notifications/insert';
import { tellOwners } from '@/lib/notifications/tell-owners';
import { filteringDb, type Row } from '../../helpers/filtering-db';

vi.mock('@/env', () => ({ env: { client: { NEXT_PUBLIC_SITE_URL: 'https://app.test' }, server: {} }, featureFlags: {} }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn() }));

const DAY = 24 * 60 * 60 * 1000;
const START = new Date('2026-12-24T08:00:00.000Z').getTime();
const at = (days: number) => new Date(START + days * DAY).toISOString();

const sent = () => vi.mocked(sendEmail).mock.calls.map(([email]) => email);

function world(extra: Record<string, Row[]> = {}) {
  return filteringDb({
    accounts: [{ id: 'a1', email: 'owner@pub.test', display_name: 'Sam' }],
    posting_defaults: [],
    notifications: [],
    social_connections: [{ id: 'c-pin', account_id: 'a1', provider: 'pinterest', status: 'active', token_expires_at: at(40), expires_at: null, metadata: { refreshTokenExpiresAt: at(3) }, access_token: null }],
    meta_ad_accounts: [{ id: 'ad-1', account_id: 'a1', token_expires_at: at(3) }],
    token_vault: [{ social_connection_id: 'c-pin', token_type: 'access' }],
    meta_ad_account_tokens: [{ account_id: 'a1', token_type: 'access' }],
    ...extra,
  });
}

async function raise(db: ReturnType<typeof world>, resourceType: string, resourceId: string) {
  await insertNotification({
    supabase: db.client as never,
    accountId: 'a1',
    category: 'connection_expiring',
    title: 'Reconnect soon',
    resourceType,
    resourceId,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('expiring connection emails', () => {
  it('sends one email per brand for Meta Ads and Pinterest, and never again for the same date', async () => {
    const db = world();
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
    await raise(db, 'connection', 'c-pin');

    await tellOwners(db.client as never);

    expect(sent()).toHaveLength(1);
    const email = sent()[0]!;
    expect(email.to).toBe('owner@pub.test');
    expect(email.html).toContain('Meta Ads');
    expect(email.html).toContain('Pinterest');
    expect(email.html).toContain('https://app.test/connections');
    for (const bad of ['undefined', 'NaN', 'Invalid Date', 'null', 'token']) expect(email.html + email.subject).not.toContain(bad);

    // The daily check and many sends over the next two days.
    for (const day of [0.5, 1, 2]) {
      vi.setSystemTime(START + day * DAY);
      await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
      await raise(db, 'connection', 'c-pin');
      await tellOwners(db.client as never);
    }
    expect(sent()).toHaveLength(1);
  });

  it('emails again for the next sign-in, through the same open notice', async () => {
    const db = world({ social_connections: [] });
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
    await tellOwners(db.client as never);
    expect(sent()).toHaveLength(1);

    // Reconnected, and 57 days later that sign-in is running out too.
    db.tables.meta_ad_accounts![0]!.token_expires_at = at(60);
    vi.setSystemTime(START + 57 * DAY);
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
    await tellOwners(db.client as never);

    expect(sent()).toHaveLength(2);
    expect(sent()[1]!.subject).toBe('Reconnect your Meta Ads within 3 days');
  });

  it('says nothing about a connection that already needs reconnecting, or holds no token', async () => {
    const db = world();
    db.tables.social_connections![0]!.status = 'needs_action';
    db.tables.meta_ad_account_tokens!.length = 0;
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
    await raise(db, 'connection', 'c-pin');

    await tellOwners(db.client as never);
    db.tables.social_connections![0]!.status = 'active';
    db.tables.token_vault!.length = 0;
    await tellOwners(db.client as never);

    // Other emails, about the broken connection itself, are not this one.
    expect(sent().filter((email) => email.html.includes('runs out'))).toEqual([]);
  });

  it('waits until four days before', async () => {
    const db = world({ meta_ad_accounts: [{ id: 'ad-1', account_id: 'a1', token_expires_at: at(6) }] });
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');

    await tellOwners(db.client as never);

    expect(sent()).toHaveLength(0);
  });

  it('counts an error, and tries again, when the email cannot be sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = world();
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('rate limited'));

    const first = await tellOwners(db.client as never);
    await tellOwners(db.client as never);

    expect(first.connections).toMatchObject({ errors: 1, emailed: 0 });
    expect(sent()).toHaveLength(2);
  });

  it('counts an error when the expiry cannot be read', async () => {
    const db = world();
    await raise(db, AD_ACCOUNT_RESOURCE, 'ad-1');
    db.fail({ table: 'meta_ad_accounts', operation: 'select' });

    const result = await tellOwners(db.client as never);

    expect(result.connections).toMatchObject({ errors: 1 });
    expect(sent()).toHaveLength(0);
  });
});
