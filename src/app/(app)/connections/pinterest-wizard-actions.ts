'use server';

import { requireAuthContext } from '@/lib/auth/server';
import { getPinterestPinDefaults, type PinterestPinDefaults } from '@/lib/connections/pinterest-pin-defaults';

/** What the wizard's pin fields need. Null for a brand without Pinterest. */
export async function loadPinterestPinDefaults(): Promise<PinterestPinDefaults | null> {
  const { accountId, features } = await requireAuthContext();
  return features?.pinterest === true ? getPinterestPinDefaults(accountId) : null;
}
