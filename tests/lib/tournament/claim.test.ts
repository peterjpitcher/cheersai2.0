import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';
import { CLAIM_EXPIRES_MS, withGenerationClaim } from '@/lib/tournament/claim';

/** Two requests cannot create the same game's posts at once. */

vi.spyOn(console, 'error').mockImplementation(() => undefined);

const seed = (claimedAt: string | null = null) => filteringDb({ tournament_fixtures: [{ id: 'f-1', generation_claimed_at: claimedAt }] });
const claimOn = (db: ReturnType<typeof seed>) => db.tables.tournament_fixtures![0]!.generation_claimed_at;

describe('the generation claim', () => {
  it('lets only one of two simultaneous runs do the work', async () => {
    const db = seed();
    const work = vi.fn(async () => new Promise<void>((resolve) => setTimeout(resolve, 5)));

    const results = await Promise.allSettled([
      withGenerationClaim(db.client as never, ['f-1'], work),
      withGenerationClaim(db.client as never, ['f-1'], work),
    ]);

    expect(work).toHaveBeenCalledTimes(1);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(claimOn(db)).toBeNull();
  });

  it('is released when the run fails', async () => {
    const db = seed();

    await expect(withGenerationClaim(db.client as never, ['f-1'], async () => {
      throw new Error('render failed');
    })).rejects.toThrow('render failed');

    expect(claimOn(db)).toBeNull();
  });

  it('can be taken again once a cut-off run has expired', async () => {
    const db = seed(new Date(Date.now() - CLAIM_EXPIRES_MS - 1000).toISOString());
    const work = vi.fn(async () => undefined);

    await withGenerationClaim(db.client as never, ['f-1'], work);

    expect(work).toHaveBeenCalledTimes(1);
  });

  it('does not run when the claim cannot be written', async () => {
    const db = seed();
    db.fail({ table: 'tournament_fixtures', operation: 'update' });
    const work = vi.fn(async () => undefined);

    await expect(withGenerationClaim(db.client as never, ['f-1'], work)).rejects.toBeDefined();
    expect(work).not.toHaveBeenCalled();
  });

  it('gives back the games already claimed when a later one is busy', async () => {
    const db = filteringDb({ tournament_fixtures: [
      { id: 'f-1', generation_claimed_at: null },
      { id: 'f-2', generation_claimed_at: new Date().toISOString() },
    ] });
    const work = vi.fn(async () => undefined);

    await expect(withGenerationClaim(db.client as never, ['f-2', 'f-1'], work)).rejects.toThrow('already being created');

    expect(work).not.toHaveBeenCalled();
    expect(db.tables.tournament_fixtures![0]!.generation_claimed_at).toBeNull();
    expect(db.tables.tournament_fixtures![1]!.generation_claimed_at).not.toBeNull();
  });

  it('runs as before while the column does not exist yet', async () => {
    const db = seed();
    const missing = { error: { code: 'PGRST204', message: "Could not find the 'generation_claimed_at' column" }, data: null };
    const chain = { update: () => chain, eq: () => chain, in: () => chain, is: () => chain, select: async () => missing };
    const work = vi.fn(async () => undefined);

    await withGenerationClaim({ ...db.client, from: () => chain } as never, ['f-1'], work);

    expect(work).toHaveBeenCalledTimes(1);
  });

  it('releases the games it did claim when a later step of the claim fails', async () => {
    const db = filteringDb({ tournament_fixtures: [
      { id: 'f-1', generation_claimed_at: null },
      { id: 'f-2', generation_claimed_at: new Date().toISOString() },
    ] });
    let claims = 0;
    // The first claim succeeds; the look for cut-off claims fails.
    db.fail({ table: 'tournament_fixtures', operation: 'update', when: (payload) => payload.generation_claimed_at !== null && ++claims === 2 });
    const work = vi.fn(async () => undefined);

    await expect(withGenerationClaim(db.client as never, ['f-1', 'f-2'], work)).rejects.toThrow();

    expect(work).not.toHaveBeenCalled();
    expect(db.tables.tournament_fixtures![0]!.generation_claimed_at).toBeNull();
  });
});
