import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  choosePinterestBoard,
  completePinterestConnect,
  initiatePinterestConnect,
} from '@/app/(app)/connections/pinterest-actions';

const USER = 'user-1';
const BRAND = 'brand-1';
const CHOICE = 'a'.repeat(43);

const state = vi.hoisted(() => ({
  featureOn: true,
  oauthState: null as null | Record<string, unknown>,
  claimed: true,
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
}));
const exchange = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => vi.fn());
const boards = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const choice = vi.hoisted(() => vi.fn(async () => 'choice-token'));
const read = vi.hoisted(() => vi.fn());
const claim = vi.hoisted(() => vi.fn(async () => true));

function context() {
  const features = { linkedin: false, pinterest: state.featureOn };
  return { user: { id: USER }, accountId: BRAND, features, brands: [{ accountId: BRAND, role: 'owner', features }] };
}

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context() }));
vi.mock('@/lib/auth/roles', () => ({
  requireOwnerContext: async () => context(),
  ownsBrand: (_: unknown, accountId: string) => accountId === BRAND,
  ownedBrandIds: () => [BRAND],
}));
vi.mock('@/env', () => ({ env: { client: { NEXT_PUBLIC_SITE_URL: 'https://app.example.test' } } }));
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
vi.mock('@/lib/connections/pinterest-config', () => ({
  isPinterestConfigured: () => true,
  pinterestClient: () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
  pinterestApiBaseUrl: () => undefined,
}));
vi.mock('@/lib/connections/pinterest-oauth', async (original) => ({
  ...(await original<typeof import('@/lib/connections/pinterest-oauth')>()),
  exchangePinterestCode: exchange,
}));
vi.mock('@/lib/platform-send/pinterest/api', async (original) => ({
  ...(await original<typeof import('@/lib/platform-send/pinterest/api')>()),
  getPinterestUserAccount: account,
  listPinterestBoards: boards,
}));
vi.mock('@/lib/connections/pinterest-persist', () => ({ savePinterestConnection: save }));
vi.mock('@/lib/connections/pinterest-choice', async (original) => ({
  ...(await original<typeof import('@/lib/connections/pinterest-choice')>()),
  createPinterestBoardChoice: choice,
  readPinterestBoardChoice: read,
  claimPinterestBoardChoice: claim,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const board = (id: number) => ({ id: String(id), name: `Board ${id}` });
const tokens = {
  accessToken: 'token',
  refreshToken: 'refresh' as string | null,
  expiresAt: '2027-02-01T00:00:00.000Z',
  refreshTokenExpiresAt: '2027-03-01T00:00:00.000Z',
  scopes: ['boards:read', 'pins:read', 'pins:write', 'user_accounts:read'],
};

beforeEach(() => {
  vi.clearAllMocks();
  state.featureOn = true;
  state.claimed = true;
  state.inserts = [];
  state.oauthState = { id: 'state-row', account_id: BRAND, created_by: USER };
  exchange.mockResolvedValue(tokens);
  account.mockResolvedValue({ id: '1', username: 'anchor' });
  boards.mockResolvedValue({ boards: [board(1)], incomplete: false });
  read.mockResolvedValue({
    ok: true,
    choice: {
      rowId: 'row',
      payload: { accountId: BRAND, account: { id: '1' }, boards: [board(1), board(2)], ...tokens },
    },
  });
});

describe('starting a Pinterest connection', () => {
  it('stores a single-brand state and sends the owner to Pinterest', async () => {
    const result = await initiatePinterestConnect();

    expect(result.redirectUrl).toContain('pinterest.com');
    expect(state.inserts).toEqual([
      { table: 'oauth_states', row: expect.objectContaining({ provider: 'pinterest', account_id: BRAND, created_by: USER }) },
    ]);
  });

  it('refuses a brand without Pinterest', async () => {
    state.featureOn = false;
    expect((await initiatePinterestConnect()).success).toBe(false);
    expect(state.inserts).toEqual([]);
  });
});

describe('finishing a Pinterest connection', () => {
  it('connects the only board', async () => {
    expect(await completePinterestConnect('code', 'state')).toEqual({ success: true });
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accountId: BRAND, board: board(1) }));
  });

  it('asks which board when there are several, saving no connection', async () => {
    boards.mockResolvedValue({ boards: [board(1), board(2)], incomplete: false });

    expect(await completePinterestConnect('code', 'state')).toEqual({ success: true, boardChoice: 'choice-token' });
    expect(save).not.toHaveBeenCalled();
  });

  it('says to make a board first when there is none', async () => {
    boards.mockResolvedValue({ boards: [], incomplete: false });

    const result = await completePinterestConnect('code', 'state');

    expect(result.error).toContain('Make a board on Pinterest');
    expect(save).not.toHaveBeenCalled();
    expect(choice).not.toHaveBeenCalled();
  });

  it.each([
    ['no refresh token', () => exchange.mockResolvedValue({ ...tokens, refreshToken: null })],
    ['no pin writing permission', () => exchange.mockResolvedValue({ ...tokens, scopes: ['boards:read'] })],
    ['a state someone else started', () => (state.oauthState = { id: 'state-row', account_id: BRAND, created_by: 'other' })],
    ['a state already used', () => (state.claimed = false)],
    ['the brand switched off since', () => (state.featureOn = false)],
  ])('saves nothing with %s', async (_label, arrange) => {
    arrange();

    expect((await completePinterestConnect('code', 'state')).success).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('choosing a board', () => {
  it('saves a board that was offered', async () => {
    expect(await choosePinterestBoard({ choice: CHOICE, boardId: '2' })).toEqual({ success: true });
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ board: board(2) }));
  });

  it('refuses a board that was not offered', async () => {
    expect((await choosePinterestBoard({ choice: CHOICE, boardId: '3' })).success).toBe(false);
    expect(claim).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses a brand without Pinterest and discards the choice', async () => {
    state.featureOn = false;

    expect((await choosePinterestBoard({ choice: CHOICE, boardId: '1' })).success).toBe(false);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });
});
