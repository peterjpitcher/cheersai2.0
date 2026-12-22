import { beforeEach, describe, expect, it, vi } from 'vitest';

import { completeLinkedInConnect, initiateLinkedInConnect } from '@/app/(app)/connections/linkedin-actions';

const USER = 'user-1';
const BRAND = 'brand-1';

const state = vi.hoisted(() => ({
  featureOn: true,
  oauthState: null as null | Record<string, unknown>,
  claimed: true,
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
}));
const exchange = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const choice = vi.hoisted(() => vi.fn(async () => 'choice-token'));

function context() {
  const features = { linkedin: state.featureOn };
  return { user: { id: USER }, accountId: BRAND, features, brands: [{ accountId: BRAND, role: 'owner', features }] };
}

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context() }));
vi.mock('@/lib/auth/roles', () => ({
  requireOwnerContext: async () => context(),
  ownsBrand: (_: unknown, accountId: string) => accountId === BRAND,
  ownedBrandIds: () => [BRAND],
}));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      let updating = false;
      const builder = {
        select: () => builder,
        eq: () => builder,
        is: () => builder,
        gt: () => builder,
        update: () => {
          updating = true;
          return builder;
        },
        insert: async (row: Record<string, unknown>) => {
          state.inserts.push({ table, row });
          return { error: null };
        },
        maybeSingle: async () => ({ data: table === 'oauth_states' ? state.oauthState : null, error: null }),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: updating && state.claimed ? [{ id: 'state-row' }] : [], error: null }).then(resolve),
      };
      return builder;
    },
  }),
}));
vi.mock('@/lib/connections/linkedin-oauth', async (original) => ({
  ...(await original<typeof import('@/lib/connections/linkedin-oauth')>()),
  isLinkedInConfigured: () => true,
  buildLinkedInOAuthUrl: (value: string) => `https://www.linkedin.com/oauth?state=${value}`,
  exchangeLinkedInCode: exchange,
}));
vi.mock('@/lib/connections/linkedin-organisations', async (original) => ({
  ...(await original<typeof import('@/lib/connections/linkedin-organisations')>()),
  listAdministeredOrganisations: list,
}));
vi.mock('@/lib/connections/linkedin-persist', () => ({ saveLinkedInConnection: save }));
vi.mock('@/lib/connections/linkedin-choice', () => ({
  createLinkedInChoice: choice,
  readLinkedInChoice: vi.fn(),
  claimLinkedInChoice: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const page = (id: number) => ({ urn: `urn:li:organization:${id}`, name: `Page ${id}` });

beforeEach(() => {
  vi.clearAllMocks();
  state.featureOn = true;
  state.claimed = true;
  state.inserts = [];
  state.oauthState = { id: 'state-row', account_id: BRAND, created_by: USER };
  exchange.mockResolvedValue({
    accessToken: 'token',
    refreshToken: null,
    expiresAt: '2027-02-01T00:00:00.000Z',
    refreshTokenExpiresAt: null,
    scopes: ['w_organization_social', 'rw_organization_admin'],
  });
});

describe('starting a LinkedIn connection', () => {
  it('stores a single-brand state that expires', async () => {
    const result = await initiateLinkedInConnect();

    expect(result.success).toBe(true);
    expect(state.inserts).toEqual([
      { table: 'oauth_states', row: expect.objectContaining({ provider: 'linkedin', account_id: BRAND, created_by: USER }) },
    ]);
  });

  it('refuses a brand without LinkedIn', async () => {
    state.featureOn = false;
    expect((await initiateLinkedInConnect()).success).toBe(false);
    expect(state.inserts).toEqual([]);
  });
});

describe('finishing a LinkedIn connection', () => {
  it('connects the only company page', async () => {
    list.mockResolvedValue({ organisations: [page(1)], memberUrn: 'urn:li:person:a' });

    expect(await completeLinkedInConnect('code', 'state')).toEqual({ success: true });
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountId: BRAND, organisation: page(1) }));
  });

  it('asks which page when there are several, saving no connection', async () => {
    list.mockResolvedValue({ organisations: [page(1), page(2)], memberUrn: null });

    expect(await completeLinkedInConnect('code', 'state')).toEqual({ success: true, organisationChoice: 'choice-token' });
    expect(save).not.toHaveBeenCalled();
  });

  it('says so when there is no company page', async () => {
    list.mockResolvedValue({ organisations: [], memberUrn: null });

    const result = await completeLinkedInConnect('code', 'state');

    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown or expired state', () => (state.oauthState = null)],
    ["another person's state", () => (state.oauthState = { id: 'state-row', account_id: BRAND, created_by: 'someone' })],
    ['a state already used', () => (state.claimed = false)],
    ['a brand without LinkedIn', () => (state.featureOn = false)],
  ])('refuses %s without using the code', async (_, arrange) => {
    arrange();

    expect((await completeLinkedInConnect('code', 'state')).success).toBe(false);
    expect(exchange).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});
