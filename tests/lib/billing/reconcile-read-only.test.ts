import type Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InMemoryBillingDb } from '../../helpers/in-memory-billing-db';
import { billingServerEnv, fakeSubscription } from '../../helpers/fake-stripe';

const serverEnv = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('@/env', () => ({ env: { server: serverEnv, client: { NEXT_PUBLIC_SITE_URL: 'https://cheers.orangejelly.co.uk' } } }));
vi.mock('@/lib/notifications/operator-alerts', () => ({ alertPossibleDoubleBilling: vi.fn() }));
const cardCheck = vi.fn();
vi.mock('@/lib/billing/trial-card-check', () => ({ runTrialCardCheck: (...args: unknown[]) => cardCheck(...args) }));

const { reconcileBrandFromStripe } = await import('@/lib/billing/reconcile');

const BRAND = '6f1d2c3b-4a59-4e68-8d7c-9b0a1f2e3d4c';
const CUSTOMER = 'cus_test_brand';

/** A Stripe that can only list subscriptions: any other call throws. */
function listOnlyStripe(subscriptions: Stripe.Subscription[]): Stripe {
  const only = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(object, key) {
        if (!(key in object)) throw new Error(`unexpected Stripe call: ${String(key)}`);
        return object[key as keyof T];
      },
    });
  return only({
    subscriptions: only({ list: async () => ({ data: subscriptions, has_more: false }) }),
  }) as unknown as Stripe;
}

let db: InMemoryBillingDb;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(serverEnv, billingServerEnv());
  delete serverEnv.TRIAL_CARD_HASH_KEY;
  db = new InMemoryBillingDb();
  db.seed('accounts', [{ id: BRAND, business_name: 'New Venue', billing_override: null }]);
  db.seed('billing_customers', [{ account_id: BRAND, stripe_customer_id: CUSTOMER }]);
});

describe('reconcile that only reads from Stripe', () => {
  it('corrects a brand whose webhook was lost, without running the card check or writing to Stripe', async () => {
    const stripe = listOnlyStripe([
      fakeSubscription({ id: 'sub_1', customer: CUSTOMER, status: 'canceled', currentPeriodEnd: '2026-12-01T00:00:00Z' }),
    ]);

    const result = await reconcileBrandFromStripe(BRAND, { service: db.client(), stripe, readStripeOnly: true });

    expect(result).toMatchObject({ outcome: 'synced', state: 'lapsed' });
    expect(db.rows('subscriptions')[0]).toMatchObject({ stripe_subscription_id: 'sub_1', status: 'canceled' });
    expect(cardCheck).not.toHaveBeenCalled();
  });
});
