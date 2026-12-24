import { NextResponse } from 'next/server';

import { reconcileBrandFromStripe } from '@/lib/billing/reconcile';
import { missingBillingEnv } from '@/lib/billing/stripe';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { mustReadAll } from '@/lib/supabase/read';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

/**
 * Daily: read every brand's subscription from Stripe and correct our rows, so
 * a webhook that was lost or gave up is put right within a day. It only reads
 * from Stripe (readStripeOnly): it never charges, cancels or changes anything
 * there. One brand's failure never stops the others; any failure makes the run
 * fail so it is seen.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Stop starting brands after this, leaving room to finish the one in hand. */
const BUDGET_MS = 220_000;

const logger = createLogger('reconcile-billing');

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const missing = missingBillingEnv('lookup');
  if (missing.length) {
    logger.error('billing reconcile cannot run: Stripe is not set up', undefined, { missing });
    return NextResponse.json({ error: 'Stripe is not set up.' }, { status: 503 });
  }

  const startedAt = Date.now();
  let accountIds: string[];
  const service = createServiceSupabaseClient();
  try {
    const rows = await mustReadAll(
      (from, to) => service.from('billing_customers').select('account_id').order('account_id').range(from, to),
      'billing customers',
    );
    accountIds = (rows as Array<{ account_id: string }>).map((row) => row.account_id);
  } catch (error) {
    logger.error('billing reconcile could not list the brands', toLoggableError(error));
    return NextResponse.json({ error: 'Could not list the brands.' }, { status: 500 });
  }

  // A different starting point each day, so a long list never leaves the same brands out.
  const offset = accountIds.length ? Math.floor(startedAt / 86_400_000) % accountIds.length : 0;
  const ordered = [...accountIds.slice(offset), ...accountIds.slice(0, offset)];

  let checked = 0;
  let failed = 0;
  for (const accountId of ordered) {
    if (Date.now() - startedAt > BUDGET_MS) break;
    try {
      await reconcileBrandFromStripe(accountId, { service, readStripeOnly: true });
    } catch (error) {
      failed += 1;
      logger.error('billing reconcile failed for a brand', toLoggableError(error), { accountId });
    }
    checked += 1;
  }

  const notReached = ordered.length - checked;
  if (notReached) logger.error('billing reconcile ran out of time', undefined, { notReached });
  return NextResponse.json({ checked, failed, notReached }, { status: failed || notReached ? 500 : 200 });
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}
