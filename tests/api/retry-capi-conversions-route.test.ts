/**
 * Tests for GET/POST /api/cron/retry-capi-conversions — the hourly retry/backfill
 * job that re-forwards consented booking conversions whose CAPI send failed or
 * never happened, within Meta's 7-day acceptance window.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createServiceSupabaseClientMock, forwardToCapiMock, verifyCronAuthMock } = vi.hoisted(() => ({
  createServiceSupabaseClientMock: vi.fn(),
  forwardToCapiMock: vi.fn(),
  verifyCronAuthMock: vi.fn(),
}));

const insertNotificationMock = vi.hoisted(() => vi.fn(async () => ({ status: 'inserted' })));
vi.mock('@/lib/notifications/insert', () => ({ insertNotification: insertNotificationMock }));

vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: createServiceSupabaseClientMock,
}));

vi.mock('@/lib/meta/conversions-api', () => ({
  forwardBookingConversionToMetaCapi: forwardToCapiMock,
}));

vi.mock('@/lib/security/cron-auth', () => ({
  verifyCronAuth: verifyCronAuthMock,
}));

import { GET } from '@/app/api/cron/retry-capi-conversions/route';

function makeRow(overrides?: Record<string, unknown>) {
  return {
    account_id: 'acc-1',
    booking_id: 'TB-1',
    meta_event_id: 'TB-1',
    booking_type: 'table',
    event_name: null,
    event_category_name: null,
    tickets: null,
    value: '25.00', // numeric columns come back as strings
    currency: 'GBP',
    source_url: null,
    occurred_at: '2026-07-06T18:00:00.000Z',
    meta_consent_granted: true,
    fbp: 'fb.1.1.1',
    fbc: null,
    client_user_agent: 'Mozilla/5.0',
    capi_status: 'failed',
    capi_error: 'Meta CAPI returned 500',
    ...overrides,
  };
}

interface Captured {
  updates: Array<{ payload: Record<string, unknown>; filters: Array<[string, unknown]> }>;
  orFilter?: string;
  limits?: number[];
  gte?: [string, unknown];
}

function buildSupabaseMock(rows: Record<string, unknown>[], captured: Captured) {
  // Brands come from the rows; each per-brand query returns only that brand's
  // rows, capped at the requested limit, like PostgREST would.
  const accountIds = [...new Set(rows.map((row) => row.account_id as string))];
  return {
    from: vi.fn((table: string) => ({
      select: vi.fn(() => {
        if (table === 'accounts') {
          return Promise.resolve({ data: accountIds.map((id) => ({ id })), error: null });
        }
        let accountId: unknown;
        let filterText = '';
        const query = {
          eq: vi.fn((column: string, value: unknown) => {
            if (column === 'account_id') accountId = value;
            return query;
          }),
          or: vi.fn((filter: string) => {
            captured.orFilter = [captured.orFilter, filter].filter(Boolean).join(' | ');
            filterText = filter;
            return query;
          }),
          gte: vi.fn((column: string, value: unknown) => {
            captured.gte = [column, value];
            return query;
          }),
          order: vi.fn(() => query),
          limit: vi.fn(async (n: number) => {
            captured.limits = [...(captured.limits ?? []), n];
            const sendable = filterText.startsWith('capi_status.is.null');
            const matching = rows.filter(
              (row) => row.account_id === accountId && (row.capi_status === 'skipped') !== sendable,
            );
            return { data: matching.slice(0, n), error: null };
          }),
        };
        return query;
      }),
      update: vi.fn((payload: Record<string, unknown>) => {
        const entry = { payload, filters: [] as Array<[string, unknown]> };
        captured.updates.push(entry);
        const builder = {
          eq(column: string, value: unknown) {
            entry.filters.push([column, value]);
            return builder;
          },
          then(resolve: (value: { error: null }) => void) {
            resolve({ error: null });
          },
        };
        return builder;
      }),
    })),
  };
}

function makeRequest() {
  return new Request('https://cheers.orangejelly.co.uk/api/cron/retry-capi-conversions');
}

describe('retry-capi-conversions cron', () => {
  let captured: Captured;

  beforeEach(() => {
    vi.clearAllMocks();
    captured = { updates: [] };
    verifyCronAuthMock.mockReturnValue({ authorised: true });
  });

  it('rejects unauthorised requests', async () => {
    verifyCronAuthMock.mockReturnValue({ authorised: false, errorMessage: 'nope', errorStatus: 401 });
    const response = await GET(makeRequest());
    expect(response.status).toBe(401);
  });

  it('sends rows that can go now ahead of rows still waiting on setup', async () => {
    const waiting = Array.from({ length: 30 }, (_, i) =>
      makeRow({ booking_id: `W-${i}`, meta_event_id: `W-${i}`, capi_status: 'skipped', capi_error: 'missing_match_keys' }),
    );
    createServiceSupabaseClientMock.mockReturnValue(
      buildSupabaseMock([...waiting, makeRow({ booking_id: 'NEW', meta_event_id: 'NEW' })], captured),
    );
    forwardToCapiMock.mockResolvedValue({ status: 'sent' });

    await GET(makeRequest());

    expect(forwardToCapiMock.mock.calls[0]![0].conversion.bookingId).toBe('NEW');
    expect(captured.limits).toEqual([25, 24]);
  });

  it('re-forwards eligible rows and records a successful send', async () => {
    createServiceSupabaseClientMock.mockReturnValue(buildSupabaseMock([makeRow()], captured));
    forwardToCapiMock.mockResolvedValue({ status: 'sent', eventId: 'TB-1' });

    const response = await GET(makeRequest());
    const body = await response.json();

    expect(body).toMatchObject({ attempted: 1, sent: 1, failed: 0, skipped: 0 });
    // Lock the PostgREST eligibility filter — a typo here silently retries nothing.
    expect(captured.orFilter).toBe(
      'capi_status.is.null,capi_status.eq.failed | and(capi_status.eq.skipped,capi_error.eq.not_configured),and(capi_status.eq.skipped,capi_error.eq.missing_match_keys)',
    );
    expect(forwardToCapiMock).toHaveBeenCalledTimes(1);
    const conversion = forwardToCapiMock.mock.calls[0]![0].conversion;
    expect(conversion.value).toBe(25); // numeric string normalised
    expect(conversion.bookingId).toBe('TB-1');

    const update = captured.updates[0]!;
    expect(update.payload).toMatchObject({ capi_status: 'sent', capi_error: null });
    expect(update.filters).toContainEqual(['account_id', 'acc-1']);
    expect(update.filters).toContainEqual(['booking_id', 'TB-1']);
  });

  it('leaves not_configured rows untouched so they stay retryable once CAPI is set up', async () => {
    createServiceSupabaseClientMock.mockReturnValue(buildSupabaseMock([makeRow()], captured));
    forwardToCapiMock.mockResolvedValue({ status: 'skipped', reason: 'not_configured' });

    const response = await GET(makeRequest());
    const body = await response.json();

    expect(body).toMatchObject({ attempted: 1, sent: 0, failed: 0, skipped: 1 });
    expect(captured.updates).toHaveLength(0);
  });

  it('leaves missing_match_keys rows untouched so they heal when match keys arrive later', async () => {
    createServiceSupabaseClientMock.mockReturnValue(buildSupabaseMock([makeRow()], captured));
    forwardToCapiMock.mockResolvedValue({ status: 'skipped', reason: 'missing_match_keys' });

    const response = await GET(makeRequest());
    const body = await response.json();

    expect(body).toMatchObject({ attempted: 1, sent: 0, failed: 0, skipped: 1 });
    // Left retryable (status untouched): a booking whose hashed match keys were not yet
    // stored at the first attempt should re-forward and send once they are populated,
    // instead of being permanently stuck as skipped.
    expect(captured.updates).toHaveLength(0);
  });

  it('never selects a row old enough for the data-retention job to have cleared its identifiers', async () => {
    // run_data_retention (20260927120000_data_retention.sql) sets fbp, fbc, IP,
    // user agent and hashed email and phone to null 7 days after occurred_at.
    // Only rows inside a shorter window may be retried, so a cleared row is never
    // re-sent with no match keys (it would sit as missing_match_keys every hour).
    createServiceSupabaseClientMock.mockReturnValue(buildSupabaseMock([makeRow()], captured));
    forwardToCapiMock.mockResolvedValue({ status: 'sent', eventId: 'TB-1' });

    const before = Date.now();
    await GET(makeRequest());

    expect(captured.gte?.[0]).toBe('occurred_at');
    const windowStart = Date.parse(String(captured.gte?.[1]));
    const identifierCutoff = before - 7 * 24 * 60 * 60 * 1000;
    expect(windowStart).toBeGreaterThan(identifierCutoff);
  });

  it('records failures with the error message', async () => {
    createServiceSupabaseClientMock.mockReturnValue(buildSupabaseMock([makeRow()], captured));
    forwardToCapiMock.mockResolvedValue({ status: 'failed', eventId: 'TB-1', error: 'boom' });

    const response = await GET(makeRequest());
    const body = await response.json();

    expect(body).toMatchObject({ attempted: 1, sent: 0, failed: 1, skipped: 0 });
    expect(captured.updates[0]!.payload).toMatchObject({ capi_status: 'failed', capi_error: 'boom' });
  });

  it("shares each run fairly so one brand's backlog cannot starve another brand", async () => {
    // Brand A has 300 rows waiting on pixel setup; brand B has 2 real retries.
    const backlog = Array.from({ length: 300 }, (_, i) =>
      makeRow({ account_id: 'brand-a', booking_id: `A-${i}`, meta_event_id: `A-${i}`, capi_status: 'skipped', capi_error: 'not_configured' }),
    );
    const brandB = [
      makeRow({ account_id: 'brand-b', booking_id: 'B-1', meta_event_id: 'B-1' }),
      makeRow({ account_id: 'brand-b', booking_id: 'B-2', meta_event_id: 'B-2' }),
    ];
    createServiceSupabaseClientMock.mockReturnValue(buildSupabaseMock([...backlog, ...brandB], captured));
    forwardToCapiMock.mockImplementation(async ({ accountId }: { accountId: string }) =>
      accountId === 'brand-b' ? { status: 'sent', eventId: 'x' } : { status: 'skipped', reason: 'not_configured' },
    );

    const body = await (await GET(makeRequest())).json();

    // Brand B is sent in this run; brand A contributes at most its per-brand share.
    expect(body).toMatchObject({ attempted: 27, sent: 2, skipped: 25 });
    // Each brand is asked for sendable rows first, then for waiting rows with the room left.
    expect(captured.limits).toEqual([25, 25, 25, 23]);
    const bookingIds = forwardToCapiMock.mock.calls.map((call) => call[0].conversion.bookingId);
    expect(bookingIds).toEqual(expect.arrayContaining(['B-1', 'B-2']));
    // Unconfigured rows stay retryable for when the pixel is set up.
    expect(captured.updates.map((u) => u.filters.find(([c]) => c === 'booking_id')?.[1])).toEqual(['B-1', 'B-2']);
  });
});

describe('bookings Meta refuses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyCronAuthMock.mockReturnValue({ authorised: true });
    createServiceSupabaseClientMock.mockReturnValue(
      buildSupabaseMock([makeRow(), makeRow({ booking_id: 'TB-2', meta_event_id: 'TB-2' })], { updates: [] }),
    );
  });

  it('tells the brand how many did not get through and fails the run when none did', async () => {
    forwardToCapiMock.mockResolvedValue({ status: 'failed', error: 'Invalid OAuth access token' });

    const response = await GET(makeRequest());

    expect(response.status).toBe(500);
    expect(insertNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acc-1', category: 'capi_send_failed', title: 'Bookings not sent to Meta: 2' }),
    );
  });

  it('passes the run when some got through, and says nothing for a skip', async () => {
    forwardToCapiMock.mockResolvedValueOnce({ status: 'sent' }).mockResolvedValueOnce({ status: 'skipped', reason: 'not_configured' });

    const response = await GET(makeRequest());

    expect(response.status).toBe(200);
    expect(insertNotificationMock).not.toHaveBeenCalled();
  });
});
