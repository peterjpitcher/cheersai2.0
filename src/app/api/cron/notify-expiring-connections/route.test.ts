/**
 * Runs the real insertNotification against an in-memory notifications table
 * that enforces the live NOT NULL columns. Mocking the helper here is what
 * hid the missing `message` column for four months.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { InMemoryNotificationsTable } from '../../../../../tests/helpers/in-memory-notifications';

vi.mock('@/lib/supabase/service', () => ({ tryCreateServiceSupabaseClient: vi.fn() }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/env', () => ({ env: { client: { NEXT_PUBLIC_SITE_URL: 'https://app.test' }, server: {} } }));

import { sendEmail } from '@/lib/email/resend';
import { tryCreateServiceSupabaseClient } from '@/lib/supabase/service';
import { GET } from './route';

const ACCOUNT_ID = '6f1b1c1e-8c2a-4c47-9a53-1f2e3d4c5b6a';
const CONNECTION_ID = '0b7d4a2e-3f5c-4e61-8a9b-2c3d4e5f6a7b';
const DAY_MS = 24 * 60 * 60 * 1000;

let table: InMemoryNotificationsTable;
let consoleError: MockInstance<typeof console.error>;

beforeAll(() => {
  process.env.CRON_SECRET = 'test-secret';
});

beforeEach(() => {
  vi.clearAllMocks();
  table = new InMemoryNotificationsTable();
  ads = [];
  adError = null;
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

const AD_ID = '9a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
let ads: Array<{ id: string; account_id: string; token_expires_at: string }> = [];
let adError: { message: string } | null = null;

/** A connection whose token expires just under `days` days from now. */
function useDb(days: number, provider = 'facebook') {
  const connection = {
    id: CONNECTION_ID,
    account_id: ACCOUNT_ID,
    provider,
    token_expires_at: new Date(Date.now() + days * DAY_MS - 60_000).toISOString(),
    expires_at: null,
  };
  const db = {
    from: vi.fn((name: string) => {
      if (name === 'notifications') return table.from(name);
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'neq', 'or', 'eq', 'gt', 'lt', 'in']) chain[method] = vi.fn(() => chain);
      chain.returns = vi.fn().mockResolvedValue({ data: name === 'meta_ad_accounts' ? ads : [connection], error: adError });
      if (name !== 'meta_ad_accounts') chain.returns = vi.fn().mockResolvedValue({ data: [connection], error: null });
      else chain.returns = vi.fn().mockResolvedValue({ data: adError ? null : ads, error: adError });
      chain.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: [{ id: ACCOUNT_ID }], error: null }).then(resolve);
      return chain;
    }),
  };
  vi.mocked(tryCreateServiceSupabaseClient).mockReturnValue(db as never);
}

async function run() {
  const res = await GET(
    new Request('http://localhost/api/cron/notify-expiring-connections', { headers: { 'x-cron-secret': 'test-secret' } }),
  );
  return { status: res.status, body: await res.json() };
}

describe('notify-expiring-connections', () => {
  it('records the in-app alert and leaves the email to the owner emails', async () => {
    useDb(3);

    const { status, body } = await run();

    expect(status).toBe(200);
    expect(body).toEqual({ processed: 1, notified: 1, skipped: 0, errors: 0 });
    expect(table.rows[0]).toMatchObject({
      account_id: ACCOUNT_ID,
      category: 'connection_expiring',
      message: 'Facebook Page: reconnect within 3 days',
      resource_type: 'connection',
      resource_id: CONNECTION_ID,
    });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('warns that the Meta Ads sign-in is running out', async () => {
    useDb(40);
    ads = [{ id: AD_ID, account_id: ACCOUNT_ID, token_expires_at: new Date(Date.now() + 5 * DAY_MS - 60_000).toISOString() }];

    const { body } = await run();

    expect(body).toEqual({ processed: 1, notified: 1, skipped: 0, errors: 0 });
    expect(table.rows[0]).toMatchObject({
      message: 'Meta Ads: reconnect within 5 days',
      resource_type: 'ad_account',
      resource_id: AD_ID,
    });
  });

  it('fails the run when the Meta Ads expiry dates cannot be read', async () => {
    useDb(3);
    adError = { message: 'statement timeout' };

    const { status, body } = await run();

    expect(status).toBe(500);
    expect(body).toMatchObject({ notified: 1, errors: 1 });
  });

  it('skips a connection already alerted in the last 24 hours', async () => {
    useDb(3);
    table.seed({
      account_id: ACCOUNT_ID,
      category: 'connection_expiring',
      message: 'Facebook Page: reconnect within 4 days',
      resource_type: 'connection',
      resource_id: CONNECTION_ID,
      created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    const { body } = await run();

    expect(body).toEqual({ processed: 1, notified: 0, skipped: 1, errors: 0 });
    expect(table.rows).toHaveLength(1);
  });

  it('treats a failed insert as a failure, not as already notified', async () => {
    useDb(3);
    table.insertError = 'connection to database lost';

    const { status, body } = await run();

    expect(status).toBe(500);
    expect(body).toEqual({ processed: 1, notified: 0, skipped: 0, errors: 1 });
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining(`Failed to record notification for connection ${CONNECTION_ID}`));
  });

  it('fails the run when the duplicate check fails', async () => {
    useDb(3);
    table.selectError = 'statement timeout';

    const { status, body } = await run();

    expect(status).toBe(500);
    expect(body).toMatchObject({ notified: 0, skipped: 0, errors: 1 });
    expect(table.rows).toHaveLength(0);
  });

  it.each([3, 1 / 24])(
    'ignores a Google connection whose access token expires in %s days: it is renewed hourly by design',
    async (days) => {
      useDb(days, 'gbp');

      const { status, body } = await run();

      expect(status).toBe(200);
      expect(body).toEqual({ processed: 0, notified: 0, skipped: 0, errors: 0 });
      expect(table.rows).toHaveLength(0);
      expect(sendEmail).not.toHaveBeenCalled();
    },
  );
});
