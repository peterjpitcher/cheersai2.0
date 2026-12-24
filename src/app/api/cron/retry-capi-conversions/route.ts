import { NextResponse } from 'next/server';

import { forwardBookingConversionToMetaCapi } from '@/lib/meta/conversions-api';
import { insertNotification } from '@/lib/notifications/insert';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('retry-capi-conversions');

export const dynamic = 'force-dynamic';

// Meta CAPI accepts events up to 7 days old; stop retrying a little before that
// so a send never arrives outside the acceptance window.
const RETRY_WINDOW_MS = 156 * 60 * 60 * 1000; // 6.5 days
const RETRY_BATCH_LIMIT = 100;

interface RetryableConversionRow {
  account_id: string;
  booking_id: string;
  meta_event_id: string | null;
  booking_type: 'event' | 'table';
  event_name: string | null;
  event_category_name: string | null;
  tickets: number | null;
  value: number | string | null;
  currency: string | null;
  source_url: string | null;
  occurred_at: string;
  meta_consent_granted: boolean;
  fbp: string | null;
  fbc: string | null;
  client_user_agent: string | null;
  capi_status: string | null;
  capi_error: string | null;
  // Present only once the advanced-matching migration has been applied.
  email_sha256?: string | null;
  phone_sha256?: string | null;
  client_ip_address?: string | null;
}

// Per-brand share of each run. Without it one brand with a large backlog (for
// example many not_configured rows waiting on pixel setup) filled the whole
// batch every run and other brands' retries never ran.
const RETRY_PER_ACCOUNT_LIMIT = 25;

/** Never tried, or a send Meta did not accept: these go first. */
const SENDABLE_FILTER = 'capi_status.is.null,capi_status.eq.failed';
/** Waiting on pixel setup or match keys: retried with whatever room is left. */
const WAITING_FILTER =
  'and(capi_status.eq.skipped,capi_error.eq.not_configured),and(capi_status.eq.skipped,capi_error.eq.missing_match_keys)';

/**
 * Retryable rows, fairly shared between brands: up to RETRY_PER_ACCOUNT_LIMIT per brand,
 * interleaved brand by brand up to RETRY_BATCH_LIMIT. not_configured and missing_match_keys rows
 * stay eligible, so a brand that sets up its pixel later still recovers inside the window, but they
 * only take the room that sendable rows leave.
 */
async function loadRetryableRowsFairly(
  supabase: ReturnType<typeof createServiceSupabaseClient>,
  windowStart: string,
): Promise<RetryableConversionRow[]> {
  const { data: accounts, error: accountsError } = await supabase.from('accounts').select('id');
  if (accountsError) throw accountsError;

  const oldest = async (accountId: string, filter: string, limit: number) => {
    // select('*') on purpose: naming the advanced-matching columns explicitly would
    // error until their migration is applied, whereas '*' degrades gracefully.
    const { data, error } = await supabase
      .from('booking_conversion_events')
      .select('*')
      .eq('account_id', accountId)
      .eq('meta_consent_granted', true)
      .or(filter)
      .gte('occurred_at', windowStart)
      .order('occurred_at', { ascending: true })
      .limit(limit);
    if (error) throw error;
    return (data ?? []) as RetryableConversionRow[];
  };

  const perAccount: RetryableConversionRow[][] = [];
  for (const account of (accounts ?? []) as Array<{ id: string }>) {
    const rows = await oldest(account.id, SENDABLE_FILTER, RETRY_PER_ACCOUNT_LIMIT);
    if (rows.length < RETRY_PER_ACCOUNT_LIMIT) {
      rows.push(...await oldest(account.id, WAITING_FILTER, RETRY_PER_ACCOUNT_LIMIT - rows.length));
    }
    if (rows.length) perAccount.push(rows);
  }

  const rows: RetryableConversionRow[] = [];
  for (let index = 0; rows.length < RETRY_BATCH_LIMIT; index++) {
    let added = false;
    for (const accountRows of perAccount) {
      if (index < accountRows.length && rows.length < RETRY_BATCH_LIMIT) {
        rows.push(accountRows[index]);
        added = true;
      }
    }
    if (!added) break;
  }
  return rows;
}

async function handle(request: Request) {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const supabase = createServiceSupabaseClient();
  const windowStart = new Date(Date.now() - RETRY_WINDOW_MS).toISOString();

  let rows: RetryableConversionRow[];
  try {
    rows = await loadRetryableRowsFairly(supabase, windowStart);
  } catch (error) {
    logger.error('Failed to load retryable conversions', toLoggableError(error));
    return NextResponse.json({ error: 'Could not load retryable conversions.' }, { status: 500 });
  }
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const failedByAccount = new Map<string, number>();

  for (const row of rows) {
    const metaEventId = row.meta_event_id?.trim() || row.booking_id;
    // Postgres numerics arrive as strings; a corrupted value must not silently
    // become NaN → 0 in the CAPI payload.
    const numericValue = row.value === null ? null : Number(row.value);
    const result = await forwardBookingConversionToMetaCapi({
      supabase,
      accountId: row.account_id,
      conversion: {
        bookingId: row.booking_id,
        metaEventId,
        bookingType: row.booking_type,
        eventName: row.event_name,
        eventCategoryName: row.event_category_name,
        tickets: row.tickets,
        value: numericValue !== null && Number.isFinite(numericValue) ? numericValue : null,
        currency: row.currency,
        sourceUrl: row.source_url,
        occurredAt: row.occurred_at,
        metaConsentGranted: row.meta_consent_granted,
        fbp: row.fbp,
        fbc: row.fbc,
        clientUserAgent: row.client_user_agent,
        emailSha256: row.email_sha256 ?? null,
        phoneSha256: row.phone_sha256 ?? null,
        clientIpAddress: row.client_ip_address ?? null,
      },
    });

    if (result.status === 'sent') sent++;
    if (result.status === 'failed') {
      failed++;
      failedByAccount.set(row.account_id, (failedByAccount.get(row.account_id) ?? 0) + 1);
    }
    if (result.status === 'skipped') skipped++;

    // 'not_configured' skips (missing pixel/token) and 'missing_match_keys' skips
    // (match-key columns not populated at first attempt) stay retryable — status
    // untouched — so the row heals as soon as the pixel/token are configured or the
    // match keys arrive, within the 7-day window.
    if (
      result.status === 'skipped' &&
      (result.reason === 'not_configured' || result.reason === 'missing_match_keys')
    ) {
      continue;
    }

    const { error: updateError } = await supabase
      .from('booking_conversion_events')
      .update({
        capi_status: result.status,
        capi_event_id: metaEventId,
        capi_sent_at: result.status === 'sent' ? new Date().toISOString() : null,
        capi_error: result.status === 'failed'
          ? result.error
          : result.status === 'skipped'
            ? result.reason
            : null,
      })
      .eq('account_id', row.account_id)
      .eq('booking_id', row.booking_id);

    if (updateError) {
      logger.error(`Failed to update status for booking ${row.booking_id}`, toLoggableError(updateError));
    }
  }

  for (const [accountId, count] of failedByAccount) {
    const notice = await insertNotification({
      supabase,
      accountId,
      category: 'capi_send_failed',
      title: `Bookings not sent to Meta: ${count}`,
      body: 'Meta refused them. Check the Conversions API token and pixel in Settings.',
      resourceType: 'account',
      resourceId: accountId,
    });
    if (notice.status === 'failed') {
      logger.error('could not store a notice', toLoggableError(notice.error));
    }
  }

  // Nothing getting through at all is a failed run, so it shows in Vercel.
  const status = failed > 0 && sent === 0 ? 500 : 200;
  return NextResponse.json({ attempted: rows.length, sent, failed, skipped }, { status });
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
