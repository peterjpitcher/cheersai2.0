import { describe, expect, it, vi } from 'vitest';

import { chooseLinkedInOrganisation } from '@/app/(app)/connections/linkedin-actions';
import { LINKEDIN_SCOPES } from '@/lib/connections/linkedin-messages';

const state = vi.hoisted(() => ({ featureOn: true, claimed: true, writes: [] as unknown[] }));
const claim = vi.hoisted(() => vi.fn(async () => state.claimed));
const read = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: async () => ({
    user: { id: 'user-1' },
    brands: [{ accountId: 'brand-1', features: { linkedin: state.featureOn } }],
  }),
}));
vi.mock('@/lib/auth/roles', () => ({ ownedBrandIds: () => ['brand-1'], ownsBrand: () => true, requireOwnerContext: vi.fn() }));
vi.mock('@/lib/connections/linkedin-choice', () => ({
  readLinkedInChoice: read,
  claimLinkedInChoice: claim,
  createLinkedInChoice: vi.fn(),
}));
vi.mock('@/lib/token-vault', () => ({
  encrypt: (value: string) => ({ ciphertext: `sealed(${value.length})`, iv: 'iv', tag: 'tag', keyVersion: 1 }),
  decrypt: vi.fn(),
}));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        insert: (row: unknown) => {
          state.writes.push([table, row]);
          return builder;
        },
        update: (row: unknown) => {
          state.writes.push([table, row]);
          return builder;
        },
        upsert: async (row: unknown) => {
          state.writes.push([table, row]);
          return { error: null };
        },
        delete: () => builder,
        single: async () => ({ data: { id: 'connection-1' }, error: null }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: [{ id: 'connection-1' }], error: null }).then(resolve),
      };
      return builder;
    },
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const CHOICE = 'a'.repeat(43);
const pick = (organisationUrn: string) => chooseLinkedInOrganisation({ choice: CHOICE, organisationUrn });

function arrange({ featureOn = true, claimed = true } = {}) {
  Object.assign(state, { featureOn, claimed, writes: [] });
  claim.mockClear();
  read.mockResolvedValue({
    ok: true,
    choice: {
      payload: {
        accountId: 'brand-1',
        accessToken: 'plain-access-token',
        refreshToken: 'plain-refresh-token',
        expiresAt: '2027-02-01T00:00:00.000Z',
        refreshTokenExpiresAt: null,
        scopes: [],
        memberUrn: null,
        organisations: [{ urn: 'urn:li:organization:1', name: 'Page 1' }],
      },
    },
  });
}

describe('choosing a LinkedIn company page', () => {
  it('saves the chosen page, with tokens only ever sealed in the vault', async () => {
    arrange();

    expect(await pick('urn:li:organization:1')).toEqual({ success: true });

    const stored = JSON.stringify(state.writes);
    expect(stored).not.toContain('plain-access-token');
    expect(stored).not.toContain('plain-refresh-token');
    expect(stored).toContain('urn:li:organization:1');
    expect(state.writes.filter((write) => (write as [string])[0] === 'token_vault')).toHaveLength(2);
  });

  it.each([
    ['a page that was not offered', {}, 'urn:li:organization:2'],
    ['a brand without LinkedIn', { featureOn: false }, 'urn:li:organization:1'],
    ['a choice already used', { claimed: false }, 'urn:li:organization:1'],
  ])('saves nothing for %s', async (_, options, urn) => {
    arrange(options);

    expect((await pick(urn)).success).toBe(false);
    expect(state.writes).toEqual([]);
  });

  it('asks LinkedIn for the two organisation scopes only', () => {
    expect(LINKEDIN_SCOPES).toEqual(['w_organization_social', 'rw_organization_admin']);
  });
});
