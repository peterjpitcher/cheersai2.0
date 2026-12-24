import type { SupabaseClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';

import { isBillingEnforcementEnabled } from '@/lib/billing/enforcement';
import { can, pastDueGraceEndsAt } from '@/lib/billing/entitlement';
import { getBrandEntitlement } from '@/lib/billing/entitlement-server';
import { ENTITLEMENT_MESSAGES } from '@/lib/billing/messages';
import { DEFAULT_TIMEZONE } from '@/lib/constants';

export interface BillingNotice {
  message: string;
  /** Whether this person can put it right from the Billing section. */
  billingLink: boolean;
}

/** When a late payment stops the brand, in words, or null when it cannot be read. */
async function graceEnd(service: SupabaseClient, accountId: string): Promise<string | null> {
  const { data, error } = await service
    .from('subscriptions')
    .select('current_period_start, current_period_end')
    .eq('account_id', accountId)
    .order('stripe_state_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ current_period_start: string | null; current_period_end: string | null }>();
  if (error) throw new Error(`subscriptions lookup failed: ${error.message}`);
  const ends = data
    ? pastDueGraceEndsAt({ currentPeriodStart: data.current_period_start, currentPeriodEnd: data.current_period_end })
    : null;
  return ends ? DateTime.fromJSDate(ends).setZone(DEFAULT_TIMEZONE).setLocale('en-GB').toFormat('cccc d LLLL') : null;
}

/**
 * What every screen says about the brand's billing, or null when there is
 * nothing to say (or billing enforcement is off). A failed read throws.
 */
export async function getBillingNotice(
  service: SupabaseClient,
  accountId: string,
  isOwner: boolean,
): Promise<BillingNotice | null> {
  if (!(await isBillingEnforcementEnabled(service))) return null;
  const state = await getBrandEntitlement(service, accountId);

  if (state === 'past_due_grace') {
    const ends = await graceEnd(service, accountId);
    const action = isOwner ? 'Update the payment details' : 'Ask an owner to update the payment details';
    return {
      message: `The last payment did not go through. ${action}${ends ? ` by ${ends}` : ''} to keep posting.`,
      billingLink: isOwner,
    };
  }
  if (can(state, 'create')) return null;
  const message = ENTITLEMENT_MESSAGES[state];
  return message ? { message, billingLink: isOwner && (state === 'lapsed' || state === 'incomplete') } : null;
}
