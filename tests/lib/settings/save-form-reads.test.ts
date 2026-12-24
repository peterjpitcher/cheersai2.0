import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Every read behind a form that saves a whole record. A read that failed must never come back as
 * an empty record, because saving the form would then write the blanks over what is stored.
 */
let failingTable: string | null = null;
const MISSING = { code: '42703', message: 'column does not exist' };

function builder(table: string): Record<string, unknown> {
  const result = () => ({ data: null, error: table === failingTable ? MISSING : null });
  const chain: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve),
    maybeSingle: () => Promise.resolve(result()),
  };
  for (const method of ['select', 'eq', 'order', 'returns', 'limit', 'in']) chain[method] = () => chain;
  return chain;
}

const context = { supabase: { from: (table: string) => builder(table) }, accountId: 'account-1' };

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => context.supabase }));

beforeEach(() => {
  failingTable = null;
});

describe.each([
  ['link_in_bio_profiles', async () => (await import('@/lib/link-in-bio/profile')).getLinkInBioProfileWithTiles()],
  ['link_in_bio_tiles', async () => (await import('@/lib/link-in-bio/profile')).getLinkInBioProfileWithTiles()],
  ['brand_profile', async () => (await import('@/lib/settings/data')).getOwnerSettings()],
  ['posting_defaults', async () => (await import('@/lib/settings/data')).getOwnerSettings()],
  ['management_app_connections', async () => (await import('@/lib/management-app/data')).getManagementConnectionSummary()],
  ['social_connections', async () => (await import('@/lib/connections/data')).listConnectionSummaries()],
])('a failed read of %s', (table, read) => {
  it('is a failure, not an empty record', async () => {
    failingTable = table;
    await expect(read()).rejects.toMatchObject({ code: '42703' });
  });
});
