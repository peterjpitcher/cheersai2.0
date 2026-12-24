/**
 * One run of generation per game at a time. The claim is a single conditional
 * update, released when the run finishes or fails. A claim left by a run that
 * was cut off expires, so the game is not stuck.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { OwnerError } from '@/lib/errors/owner-message';
import { tournamentDebugError } from '@/lib/tournament/debug';

/** Longer than any request is allowed to run. */
export const CLAIM_EXPIRES_MS = 15 * 60_000;

const BUSY = 'Posts for this game are already being created. Wait a minute, then check the planner.';

/** The column is added by a migration; without it generation runs unclaimed, as before. */
function isColumnMissing(error: { code?: string; message?: string }): boolean {
  return (error.code === '42703' || error.code === 'PGRST204') && /generation_claimed_at/.test(error.message ?? '');
}

export async function withGenerationClaim<T>(
  db: SupabaseClient,
  fixtureIds: string[],
  run: () => Promise<T>,
): Promise<T> {
  const stamp = new Date().toISOString();
  const expired = new Date(Date.now() - CLAIM_EXPIRES_MS).toISOString();
  const claimed: string[] = [];
  const claim = () => db.from('tournament_fixtures').update({ generation_claimed_at: stamp });

  try {
    for (const id of [...new Set(fixtureIds)].sort()) {
      let { data, error } = await claim().eq('id', id).is('generation_claimed_at', null).select('id');
      if (!error && !data?.length) {
        ({ data, error } = await claim().eq('id', id).lt('generation_claimed_at', expired).select('id'));
      }
      if (error) {
        if (!isColumnMissing(error)) throw error;
        tournamentDebugError('generate.claim.column-missing', error, {});
        break;
      }
      if (!data?.length) throw new OwnerError(BUSY);
      claimed.push(id);
    }
    return await run();
  } finally {
    for (const id of claimed) {
      const { error } = await db
        .from('tournament_fixtures')
        .update({ generation_claimed_at: null })
        .eq('id', id)
        .eq('generation_claimed_at', stamp);
      // It expires by itself, so a failed release must not hide the run's result.
      if (error) tournamentDebugError('generate.claim.release-failed', error, {});
    }
  }
}
