import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A failed post in a bulk run reports plain words, never the text of the underlying error. */

const state = vi.hoisted(() => ({ from: (() => null) as (table: string) => unknown }));

vi.mock('@/lib/publishing/queue', () => ({ enqueueAndDispatch: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => state.from(table),
    rpc: async () => ({ data: null, error: null }),
  }),
}));

vi.mock('@/lib/tournament/brand', () => ({ requireTournamentBrand: vi.fn().mockResolvedValue({ name: 'Venue', bookingUrl: 'https://www.the-anchor.pub/book-table', accentColour: '#FFFFFF', footerNote: null }), printedHost: () => 'the-anchor.pub' }));

import { bulkGenerateContent } from '@/lib/tournament/generate';

const RAW = 'relation "secret_table" does not exist';
const fixture = { id: 'fixture-1', matchNumber: 1, teamA: 'A', teamB: 'B', showing: true, teamsConfirmed: true, contentGenerated: false, kickOffAt: '2027-02-06T14:00:00Z' };

function tournament(sport: string) {
  return { id: 'tournament-1', accountId: 'account-1', sport, status: 'active', baseImageSquareId: null, baseImageStoryId: null };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('bulk generation', () => {
  it.each(['football', 'rugby_union'])('hides the technical text of a failed %s post', async (sport) => {
    // A rugby run first looks for old round-ups; let that read answer, then break everything.
    const none = { select: () => none, eq: () => none, is: () => none, in: () => none, contains: async () => ({ data: [], error: null }) };
    let reads = sport === 'rugby_union' ? 1 : 0;
    state.from = () => {
      if (reads-- > 0) return none;
      throw new Error(RAW);
    };
    const result = await bulkGenerateContent(tournament(sport) as never, [fixture as never]);
    expect(result.errors).toEqual([{ fixtureId: 'fixture-1', error: 'This post could not be created. Please try again.' }]);
  });
});
