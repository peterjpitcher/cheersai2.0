/**
 * One owner with one brand and a Facebook connection, in the local database.
 * The password and the connection token are made up afresh on every run.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { createClient } from '@supabase/supabase-js';

import { assertLocalUrl } from './local-only';

export interface SeededOwner {
  email: string;
  password: string;
  accountId: string;
}

export async function seedOwner(run: string): Promise<SeededOwner> {
  const url = assertLocalUrl('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL);
  const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const email = `journeys-${run}@example.test`;
  const password = `${randomBytes(24).toString('base64url')}aA1!`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`Could not create the test user: ${error?.message}`);
  const userId = data.user.id;
  const accountId = randomUUID();

  const insert = async (table: string, row: Record<string, unknown>): Promise<void> => {
    const { error: failed } = await db.from(table).insert(row);
    if (failed) throw new Error(`Could not seed ${table}: ${failed.message}`);
  };

  await insert('accounts', {
    id: accountId,
    business_name: `Journey Arms ${run}`,
    display_name: `Journey Arms ${run}`,
    email,
    timezone: 'Europe/London',
    created_by_user_id: userId,
    auth_user_id: userId,
  });
  await insert('account_members', { account_id: accountId, user_id: userId, role: 'owner', created_by: userId });
  await insert('brand_profile', { account_id: accountId, business_type: 'pub' });
  // Scheduling needs a connected page. Nothing is sent: no sender runs locally.
  await insert('social_connections', {
    account_id: accountId,
    provider: 'facebook',
    status: 'active',
    access_token: randomBytes(24).toString('hex'),
    metadata: { pageId: 'journey-page' },
  });

  return { email, password, accountId };
}
