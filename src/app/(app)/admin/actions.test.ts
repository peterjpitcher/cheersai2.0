import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRequireAuthContext = vi.fn();
vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: mockRequireAuthContext,
}));

const mockLoggerError = vi.fn();
vi.mock('@/lib/logging', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: mockLoggerError }),
}));

const mockLogAdminEvent = vi.fn();
vi.mock('@/lib/admin/audit', () => ({
  recordAdminEvent: async (...a: unknown[]) => {
    // The real one never throws (src/lib/admin/audit.ts).
    try {
      await mockLogAdminEvent(...a);
    } catch {}
  },
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const mockGetBrandEntitlement = vi.fn();
vi.mock('@/lib/billing/entitlement-server', () => ({ getBrandEntitlement: (...a: unknown[]) => mockGetBrandEntitlement(...a) }));
const mockReleaseHeld = vi.fn();
const mockOffboard = vi.fn();
const mockPurge = vi.fn();
vi.mock('@/lib/admin/offboarding', () => ({
  offboardBrand: (...a: unknown[]) => mockOffboard(...a),
  purgeBrand: (...a: unknown[]) => mockPurge(...a),
}));
vi.mock('@/lib/billing/publish-hold', () => ({ releaseHeldPublishJobs: (...a: unknown[]) => mockReleaseHeld(...a) }));
const mockReconcile = vi.fn();
const mockHasLiveSubscription = vi.fn();
vi.mock('@/lib/billing/reconcile', () => ({
  reconcileBrandFromStripe: (...a: unknown[]) => mockReconcile(...a),
  hasLiveCheersSubscription: (...a: unknown[]) => mockHasLiveSubscription(...a),
}));
const mockMissingBillingEnv = vi.fn((): string[] => []);
vi.mock('@/lib/billing/stripe', () => ({ missingBillingEnv: () => mockMissingBillingEnv() }));

// Configurable service-client responses.
const state = {
  accountsInsert: { data: { id: 'brand-1' } as { id: string } | null, error: null as unknown },
  brandLookup: { data: { business_name: 'The New Venue' } as { business_name: string } | null, error: null as unknown },
  appAdminsCount: { count: 2 as number | null, error: null as unknown },
  mutationError: null as unknown,
  added: [{ account_id: 'a' }] as unknown[],
  owners: [{ user_id: 'o' }] as unknown[],
};

const insertCalls: Array<{ table: string; row: unknown }> = [];
const updateCalls: unknown[] = [];
const upsertCalls: Array<{ row: unknown; options: unknown }> = [];

function buildSupabase() {
  const b: Record<string, unknown> = {};
  let table = '';
  b.insert = (row: unknown) => {
    insertCalls.push({ table, row });
    return b;
  };
  b.update = (row: unknown) => {
    updateCalls.push(row);
    return b;
  };
  b.upsert = (row: unknown, options: unknown) => {
    upsertCalls.push({ row, options });
    return { select: () => Promise.resolve({ data: state.added, error: state.mutationError }) };
  };
  b.select = (_cols?: string, opts?: { head?: boolean }) => {
    if (opts?.head) return Promise.resolve(state.appAdminsCount);
    return b;
  };
  b.single = () => Promise.resolve(state.accountsInsert);
  b.maybeSingle = () => Promise.resolve(state.brandLookup);
  b.delete = () => b;
  b.limit = () => Promise.resolve({ data: state.owners, error: null });
  b.eq = () => b;
  b.then = (resolve: (v: unknown) => unknown) => resolve({ error: state.mutationError });
  return {
    from: (name: string) => {
      table = name;
      return b;
    },
  };
}

const SUPER_ADMIN_CTX = {
  user: { id: '11111111-1111-1111-1111-111111111111' },
  supabase: buildSupabase(),
  accountId: 'acc-1',
  activeAccountId: 'acc-1',
  brands: [],
  isSuperAdmin: true,
};

const A_USER = '22222222-2222-4222-8222-222222222222';
const A_BRAND = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  vi.clearAllMocks();
  insertCalls.length = 0;
  updateCalls.length = 0;
  state.accountsInsert = { data: { id: 'brand-1' }, error: null };
  state.brandLookup = { data: { business_name: 'The New Venue' }, error: null };
  state.appAdminsCount = { count: 2, error: null };
  state.mutationError = null;
  state.added = [{ account_id: 'a' }];
  state.owners = [{ user_id: 'o' }];
  mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, supabase: buildSupabase() });
});

describe('admin actions — authorization', () => {
  it('returns Forbidden when the caller is not a super-admin', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { createBrand, assignMembership, setSuperAdmin } = await import('./actions');
    expect(await createBrand({ name: 'X', email: 'x@y.com' })).toEqual({ error: 'Forbidden.' });
    expect(await assignMembership(A_USER, A_BRAND)).toEqual({ error: 'Forbidden.' });
    expect(await setSuperAdmin(A_USER, true)).toEqual({ error: 'Forbidden.' });
  });
});

describe('createBrand', () => {
  it('creates a brand and audits it', async () => {
    const { createBrand } = await import('./actions');
    const result = await createBrand({ name: 'The Anchor', email: 'hi@anchor.pub' });
    expect(result).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'create_brand', targetAccountId: 'brand-1' }),
    );
  });

  it('sets every column the live accounts table requires, with the creator as legacy owner', async () => {
    const { createBrand } = await import('./actions');
    await createBrand({ name: 'Orange Jelly', email: 'peter@orangejelly.co.uk' });

    expect(insertCalls).toEqual([
      {
        table: 'accounts',
        row: {
          business_name: 'Orange Jelly',
          email: 'peter@orangejelly.co.uk',
          timezone: 'Europe/London',
          created_by_user_id: SUPER_ADMIN_CTX.user.id,
          auth_user_id: SUPER_ADMIN_CTX.user.id,
        },
      },
    ]);
  });

  it('logs the database error and shows a generic failure when the insert fails', async () => {
    state.accountsInsert = { data: null, error: { code: '23502', message: 'null value in column "id"' } };
    const { createBrand } = await import('./actions');
    const result = await createBrand({ name: 'Orange Jelly', email: 'peter@orangejelly.co.uk' });

    expect(result).toEqual({ error: 'Could not create the brand.' });
    expect(mockLoggerError).toHaveBeenCalledWith(
      'create brand failed',
      undefined,
      expect.objectContaining({ code: '23502', reason: 'null value in column "id"' }),
    );
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });

  it('rejects a blank name', async () => {
    const { createBrand } = await import('./actions');
    const result = await createBrand({ name: '  ', email: 'hi@anchor.pub' });
    expect(result.error).toBeDefined();
    expect(result.success).toBeUndefined();
  });
});

describe('setSuperAdmin — last-admin protection', () => {
  it('blocks removing the last administrator', async () => {
    state.appAdminsCount = { count: 1, error: null };
    const { setSuperAdmin } = await import('./actions');
    const result = await setSuperAdmin(A_USER, false);
    expect(result).toEqual({ error: 'Cannot remove the last administrator.' });
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });

  it('allows removing an admin when others remain', async () => {
    state.appAdminsCount = { count: 3, error: null };
    const { setSuperAdmin } = await import('./actions');
    const result = await setSuperAdmin(A_USER, false);
    expect(result).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'revoke_admin', targetUserId: A_USER }),
    );
  });

  it('grants admin', async () => {
    const { setSuperAdmin } = await import('./actions');
    const result = await setSuperAdmin(A_USER, true);
    expect(result).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'grant_admin', targetUserId: A_USER }),
    );
  });
});

describe('booking-conversion ingest key', () => {
  it('returns Forbidden when the caller is not a super-admin', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { generateBookingIngestKey, clearBookingIngestKey } = await import('./actions');
    expect(await generateBookingIngestKey(A_BRAND)).toEqual({ error: 'Forbidden.' });
    expect(await clearBookingIngestKey(A_BRAND)).toEqual({ error: 'Forbidden.' });
  });

  it('rejects a non-uuid brand id', async () => {
    const { generateBookingIngestKey } = await import('./actions');
    expect(await generateBookingIngestKey('not-a-uuid')).toEqual({ error: 'Invalid brand.' });
  });

  it('generates a prefixed key, returns it once, and audits it', async () => {
    const { generateBookingIngestKey } = await import('./actions');
    const result = await generateBookingIngestKey(A_BRAND);
    expect(result.success).toBe(true);
    expect(result.key).toMatch(/^bce_[A-Za-z0-9_-]{43}$/);
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'set_booking_key', targetAccountId: A_BRAND }),
    );
  });

  it('stores only the hash of the key, and clearing removes both forms', async () => {
    const { generateBookingIngestKey, clearBookingIngestKey } = await import('./actions');
    const result = await generateBookingIngestKey(A_BRAND);
    expect(updateCalls[0]).toEqual({
      booking_ingest_secret_hash: createHash('sha256').update(result.key!).digest('hex'),
      booking_ingest_secret: null,
    });
    await clearBookingIngestKey(A_BRAND);
    expect(updateCalls[1]).toEqual({ booking_ingest_secret_hash: null, booking_ingest_secret: null });
  });

  it('never logs the generated key', async () => {
    const { generateBookingIngestKey } = await import('./actions');
    const result = await generateBookingIngestKey(A_BRAND);
    expect(JSON.stringify(mockLogAdminEvent.mock.calls)).not.toContain(result.key);
  });

  it('disables ingestion and audits it', async () => {
    const { clearBookingIngestKey } = await import('./actions');
    const result = await clearBookingIngestKey(A_BRAND);
    expect(result).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'clear_booking_key', targetAccountId: A_BRAND }),
    );
  });
});

describe('membership', () => {
  it('rejects non-uuid ids', async () => {
    const { assignMembership } = await import('./actions');
    expect(await assignMembership('not-a-uuid', A_BRAND)).toEqual({ error: 'Invalid user or brand.' });
  });

  it('assigns membership and audits it', async () => {
    const { assignMembership } = await import('./actions');
    const result = await assignMembership(A_USER, A_BRAND);
    expect(result).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'assign_member', targetUserId: A_USER, targetAccountId: A_BRAND }),
    );
  });
});

describe('setBrandFeature', () => {
  it('returns Forbidden when the caller is not a super-admin', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature(A_BRAND, 'paidAds', true)).toEqual({ error: 'Forbidden.' });
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });

  it('rejects an unknown feature or a non-uuid brand', async () => {
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature('not-a-uuid', 'paidAds', true)).toEqual({ error: 'Invalid brand.' });
    expect(await setBrandFeature(A_BRAND, 'everything' as never, true)).toEqual({ error: 'Invalid feature.' });
  });

  it('switches a feature and audits who did it', async () => {
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature(A_BRAND, 'tournaments', true)).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'set_brand_feature',
        targetAccountId: A_BRAND,
        detail: { feature: 'tournaments', enabled: true },
      }),
    );
  });

  it('switches Google posting, the owner-only channel, and audits it', async () => {
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature(A_BRAND, 'googlePosts', true)).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { feature: 'googlePosts', enabled: true } }),
    );
  });

  it.each(['linkedin', 'pinterest'] as const)('switches %s on for a brand and audits it', async (feature) => {
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature(A_BRAND, feature, true)).toEqual({ success: true });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { feature, enabled: true } }),
    );
  });

  it('refuses Google posting from anyone but a super-admin', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature(A_BRAND, 'googlePosts', true)).toEqual({ error: 'Forbidden.' });
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });

  it('reports a failed update without auditing success', async () => {
    state.accountsInsert = { data: null, error: { message: 'db down' } };
    const { setBrandFeature } = await import('./actions');
    expect(await setBrandFeature(A_BRAND, 'paidAds', false)).toEqual({ error: 'Could not update the feature.' });
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });
});

describe('setBillingOverride', () => {
  beforeEach(() => {
    mockGetBrandEntitlement.mockResolvedValue('comped');
    mockReleaseHeld.mockResolvedValue({ released: 3, stillHeld: 1 });
    mockHasLiveSubscription.mockResolvedValue(false);
  });

  it('refuses Free while the brand still has a live Stripe subscription, changing nothing', async () => {
    mockHasLiveSubscription.mockResolvedValue(true);
    const { setBillingOverride } = await import('./actions');
    expect(await setBillingOverride(A_BRAND, 'comped')).toEqual({
      error: 'This brand still has a Stripe subscription. Cancel it in Stripe first, then set it to Free.',
    });
    expect(mockHasLiveSubscription).toHaveBeenCalledWith(expect.anything(), A_BRAND);
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
    expect(mockReleaseHeld).not.toHaveBeenCalled();
  });

  it('refuses Free when Stripe cannot be checked (fails closed)', async () => {
    mockHasLiveSubscription.mockRejectedValue(new Error('Stripe API unavailable'));
    const { setBillingOverride } = await import('./actions');
    expect((await setBillingOverride(A_BRAND, 'comped')).error).toMatch(/Could not check the brand's Stripe subscription/);
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalled();
  });

  it('suspends a brand that Stripe still bills, and says Stripe keeps billing it', async () => {
    mockHasLiveSubscription.mockResolvedValue(true);
    mockGetBrandEntitlement.mockResolvedValue('suspended');
    const { setBillingOverride } = await import('./actions');
    const result = await setBillingOverride(A_BRAND, 'suspended');
    expect(result).toMatchObject({ success: true, notice: 'Stripe keeps billing this brand until its subscription is cancelled in Stripe.' });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'set_billing_override', detail: { override: 'suspended' } }));
  });

  it('still suspends when Stripe cannot be checked, with a warning', async () => {
    mockHasLiveSubscription.mockRejectedValue(new Error('Stripe API unavailable'));
    mockGetBrandEntitlement.mockResolvedValue('suspended');
    const { setBillingOverride } = await import('./actions');
    const result = await setBillingOverride(A_BRAND, 'suspended');
    expect(result.success).toBe(true);
    expect(result.notice).toMatch(/Stripe could not be checked/);
  });

  it('does not check Stripe when handing the brand back to Stripe', async () => {
    const { setBillingOverride } = await import('./actions');
    expect((await setBillingOverride(A_BRAND, null)).success).toBe(true);
    expect(mockHasLiveSubscription).not.toHaveBeenCalled();
  });

  it('returns Forbidden when the caller is not a super-admin', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { setBillingOverride } = await import('./actions');
    expect(await setBillingOverride(A_BRAND, 'comped')).toEqual({ error: 'Forbidden.' });
  });

  it('rejects an unknown state or a non-uuid brand', async () => {
    const { setBillingOverride } = await import('./actions');
    expect(await setBillingOverride('nope', 'comped')).toEqual({ error: 'Invalid brand.' });
    expect(await setBillingOverride(A_BRAND, 'free' as never)).toEqual({ error: 'Invalid billing state.' });
  });

  it('makes a brand free, audits it and releases its future held posts', async () => {
    const { setBillingOverride } = await import('./actions');
    expect(await setBillingOverride(A_BRAND, 'comped')).toEqual({ success: true, released: 3, stillHeld: 1 });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'set_billing_override', targetAccountId: A_BRAND, detail: { override: 'comped' } }),
    );
    expect(mockReleaseHeld).toHaveBeenCalledWith(expect.anything(), A_BRAND);
  });

  it('does not release anything when the brand still may not publish', async () => {
    mockGetBrandEntitlement.mockResolvedValue('suspended');
    const { setBillingOverride } = await import('./actions');
    expect(await setBillingOverride(A_BRAND, 'suspended')).toStrictEqual({ success: true, released: undefined, stillHeld: undefined });
    expect(mockReleaseHeld).not.toHaveBeenCalled();
  });

  it('reports a release failure instead of claiming success', async () => {
    mockReleaseHeld.mockRejectedValue(new Error('db down'));
    const { setBillingOverride } = await import('./actions');
    expect((await setBillingOverride(A_BRAND, null)).error).toMatch(/held posts could not be released/);
  });

  it('reports a failed update without auditing', async () => {
    state.accountsInsert = { data: null, error: { message: 'db down' } };
    const { setBillingOverride } = await import('./actions');
    expect(await setBillingOverride(A_BRAND, 'comped')).toEqual({ error: 'Could not update the billing state.' });
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });
});

describe('resyncBrandFromStripe', () => {
  beforeEach(() => {
    mockMissingBillingEnv.mockReturnValue([]);
    mockReconcile.mockResolvedValue({ outcome: 'synced', subscriptionId: 'sub_1', status: 'active', state: 'active', released: 2, stillHeld: 0 });
  });

  it('returns Forbidden when the caller is not a super-admin', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { resyncBrandFromStripe } = await import('./actions');
    expect(await resyncBrandFromStripe(A_BRAND)).toEqual({ error: 'Forbidden.' });
    expect(mockReconcile).not.toHaveBeenCalled();
  });

  it('rejects a non-uuid brand', async () => {
    const { resyncBrandFromStripe } = await import('./actions');
    expect(await resyncBrandFromStripe('nope')).toEqual({ error: 'Invalid brand.' });
  });

  it('says billing is not set up when Stripe settings are missing', async () => {
    mockMissingBillingEnv.mockReturnValue(['STRIPE_SECRET_KEY']);
    const { resyncBrandFromStripe } = await import('./actions');
    expect((await resyncBrandFromStripe(A_BRAND)).error).toMatch(/Billing is not set up yet/);
    expect(mockReconcile).not.toHaveBeenCalled();
  });

  it('re-syncs through the shared reconcile and audits it', async () => {
    const { resyncBrandFromStripe } = await import('./actions');
    expect(await resyncBrandFromStripe(A_BRAND)).toEqual({
      success: true,
      message: 'Subscription updated from Stripe.',
      state: 'active',
      released: 2,
    });
    expect(mockReconcile).toHaveBeenCalledWith(A_BRAND, expect.objectContaining({ service: expect.anything() }));
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'stripe_resync',
        targetAccountId: A_BRAND,
        detail: expect.objectContaining({ outcome: 'synced', subscriptionId: 'sub_1', state: 'active' }),
      }),
    );
  });

  it('reports and audits a failure instead of claiming success', async () => {
    mockReconcile.mockRejectedValue(new Error('Stripe API unavailable'));
    const { resyncBrandFromStripe } = await import('./actions');
    const result = await resyncBrandFromStripe(A_BRAND);
    expect(result.error).toMatch(/Re-sync failed: Stripe API unavailable/);
    expect(result.success).toBeUndefined();
    expect(mockLoggerError).toHaveBeenCalled();
    expect(mockLogAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'stripe_resync', result: 'failure' }));
  });
});

describe('offboarding actions', () => {
  beforeEach(() => {
    mockOffboard.mockResolvedValue({ postsStopped: 2, connectionsRevoked: 1, purgeAfter: '2026-10-31T12:00:00.000Z' });
    mockPurge.mockResolvedValue({ filesDeleted: 5, loginsDeleted: 1, loginsNotDeleted: [] });
  });

  it('are super-admin only', async () => {
    mockRequireAuthContext.mockResolvedValue({ ...SUPER_ADMIN_CTX, isSuperAdmin: false, supabase: buildSupabase() });
    const { offboardBrandAction, purgeBrandAction } = await import('./actions');
    expect(await offboardBrandAction(A_BRAND, 'The New Venue')).toEqual({ error: 'Forbidden.' });
    expect(await purgeBrandAction(A_BRAND, 'The New Venue')).toEqual({ error: 'Forbidden.' });
    expect(mockOffboard).not.toHaveBeenCalled();
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it('need the brand name typed exactly', async () => {
    const { offboardBrandAction, purgeBrandAction } = await import('./actions');
    expect(await offboardBrandAction(A_BRAND, 'the new venue')).toEqual({ error: 'Type the brand name exactly to confirm.' });
    expect(await purgeBrandAction(A_BRAND, '')).toEqual({ error: 'Type the brand name exactly to confirm.' });
    expect(mockOffboard).not.toHaveBeenCalled();
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it('offboard and purge run and are audited when confirmed', async () => {
    const { offboardBrandAction, purgeBrandAction } = await import('./actions');
    expect(await offboardBrandAction(A_BRAND, 'The New Venue')).toEqual({ success: true, purgeAfter: '2026-10-31T12:00:00.000Z' });
    expect(await purgeBrandAction(A_BRAND, 'The New Venue')).toEqual({ success: true, filesDeleted: 5, loginsDeleted: 1, loginsNotDeleted: [] });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'offboard_brand', targetAccountId: A_BRAND }));
    expect(mockLogAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'purge_brand', targetAccountId: A_BRAND }));
  });

  it('report and log any login the purge could not delete', async () => {
    const stuck = [{ userId: 'user-9', reason: 'Database error deleting user' }];
    mockPurge.mockResolvedValueOnce({ filesDeleted: 5, loginsDeleted: 0, loginsNotDeleted: stuck });
    const { purgeBrandAction } = await import('./actions');
    expect(await purgeBrandAction(A_BRAND, 'The New Venue')).toEqual({ success: true, filesDeleted: 5, loginsDeleted: 0, loginsNotDeleted: stuck });
    expect(mockLoggerError).toHaveBeenCalledWith('purge brand left logins behind', undefined, { accountId: A_BRAND, logins: stuck });
    expect(mockLogAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'purge_brand', detail: expect.objectContaining({ loginsNotDeleted: stuck }) }),
    );
  });

  it('pass a refusal through and report a failure without claiming success', async () => {
    mockOffboard.mockResolvedValueOnce({ error: "Cancel the brand's Stripe subscription first, then offboard." });
    mockPurge.mockRejectedValueOnce(new Error('storage down'));
    const { offboardBrandAction, purgeBrandAction } = await import('./actions');
    expect(await offboardBrandAction(A_BRAND, 'The New Venue')).toEqual({ error: "Cancel the brand's Stripe subscription first, then offboard." });
    expect((await purgeBrandAction(A_BRAND, 'The New Venue')).error).toMatch(/stopped part-way/);
    expect(mockLogAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'purge_brand', result: 'failure' }));
  });
});

describe('granting and removing brand access', () => {
  it('adds a member by default and never changes the role someone already has', async () => {
    upsertCalls.length = 0;
    const { assignMembership } = await import('./actions');

    expect(await assignMembership(A_USER, A_BRAND)).toEqual({ success: true });
    expect(upsertCalls).toEqual([
      {
        row: expect.objectContaining({ user_id: A_USER, account_id: A_BRAND, role: 'member' }),
        options: { onConflict: 'account_id,user_id', ignoreDuplicates: true },
      },
    ]);
  });

  it('does not report success, or record a role, for someone who already has access', async () => {
    state.added = [];
    mockLogAdminEvent.mockClear();
    const { assignMembership } = await import('./actions');

    expect(await assignMembership(A_USER, A_BRAND, 'owner')).toEqual({ error: expect.stringContaining('already have access') });
    expect(mockLogAdminEvent).not.toHaveBeenCalled();
  });

  it('warns when the brand has no owner after adding a member', async () => {
    state.owners = [];
    const { assignMembership } = await import('./actions');

    expect(await assignMembership(A_USER, A_BRAND)).toEqual({ success: true, notice: expect.stringContaining('has no owner') });
  });

  it('says why the only owner cannot be removed', async () => {
    state.mutationError = { code: '23514', message: 'a brand must keep at least one owner' };
    const { revokeMembership } = await import('./actions');

    expect(await revokeMembership(A_USER, A_BRAND)).toEqual({
      error: 'They are the only owner of this brand. Make someone else an owner first.',
    });
  });
});

describe('new venue time zone', () => {
  it('is London whatever else is sent', async () => {
    insertCalls.length = 0;
    const { createBrand } = await import('./actions');

    await createBrand({ name: 'New Venue', email: 'a@b.test', timezone: 'America/New_York' } as never);

    expect(insertCalls.find((call) => call.table === 'accounts')?.row).toMatchObject({ timezone: 'Europe/London' });
  });
});
