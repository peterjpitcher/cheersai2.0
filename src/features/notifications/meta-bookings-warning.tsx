/**
 * "Bookings not sent to Meta", for a page that reports on ads. Renders nothing
 * when every recent booking got through.
 */

import { AlertTriangle } from 'lucide-react';

import { requireAuthContext } from '@/lib/auth/server';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

/** Meta takes an event up to seven days old. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const windowStart = (): string => new Date(Date.now() - WINDOW_MS).toISOString();

export async function MetaBookingsWarning(): Promise<React.ReactElement | null> {
  const { accountId } = await requireAuthContext();
  const { data, count, error } = await createServiceSupabaseClient()
    .from('booking_conversion_events')
    .select('capi_error', { count: 'exact' })
    .eq('account_id', accountId)
    .eq('capi_status', 'failed')
    .gte('occurred_at', windowStart())
    .order('occurred_at', { ascending: false })
    .limit(1);

  if (!error && !count) return null;

  const reason = (data?.[0] as { capi_error?: string | null } | undefined)?.capi_error;
  return (
    <section
      role="alert"
      className="flex items-start gap-3 rounded-lg border p-4 text-sm"
      style={{ borderColor: 'var(--c-orange)', backgroundColor: 'var(--c-orange-tint)', color: 'var(--c-ink)' }}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      {error ? (
        <p>We could not check whether your bookings are reaching Meta. Refresh the page to try again.</p>
      ) : (
        <div>
          <p className="font-medium">Bookings not sent to Meta: {count}</p>
          <p style={{ color: 'var(--c-ink-2)' }}>
            {/token|oauth|expired|190/i.test(reason ?? '')
              ? 'Meta no longer accepts the Conversions API token. Save a new one in Settings.'
              : 'Meta refused them. Check the Conversions API token and pixel in Settings.'}
          </p>
        </div>
      )}
    </section>
  );
}
