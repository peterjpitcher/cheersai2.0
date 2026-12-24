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

const BUSY = 'Posts for this game are already being created. Wait a few minutes, then check the planner.';
/** For a change to a game or tournament while its posts are being made. */
export const CHANGE_BUSY = 'Posts are being created right now, so nothing was changed. Try again in a few minutes.';
/** Ids per request, so its address stays short. */
const CHUNK = 100;

/** The column is added by a migration; without it generation runs unclaimed, as before. */
function isColumnMissing(error: { code?: string; message?: string }): boolean {
  return (error.code === '42703' || error.code === 'PGRST204') && /generation_claimed_at/.test(error.message ?? '');
}

export async function withGenerationClaim<T>(
  db: SupabaseClient,
  fixtureIds: string[],
  run: () => Promise<T>,
  busyMessage: string = BUSY,
): Promise<T> {
  const stamp = new Date().toISOString();
  const expired = new Date(Date.now() - CLAIM_EXPIRES_MS).toISOString();
  const claimed: string[] = [];
  const claim = () => db.from('tournament_fixtures').update({ generation_claimed_at: stamp });

  try {
    const ids = [...new Set(fixtureIds)].sort();
    for (let start = 0; start < ids.length; start += CHUNK) {
      const chunk = ids.slice(start, start + CHUNK);
      const free = await claim().in('id', chunk).is('generation_claimed_at', null).select('id');
      let error = free.error;
      const got = ((free.data ?? []) as Array<{ id: string }>).map((row) => row.id);
      // Recorded as soon as they are ours, so a later failure still releases them.
      claimed.push(...got);
      if (!error && got.length < chunk.length) {
        const stale = await claim().in('id', chunk.filter((id) => !got.includes(id))).lt('generation_claimed_at', expired).select('id');
        error = stale.error;
        const taken = ((stale.data ?? []) as Array<{ id: string }>).map((row) => row.id);
        got.push(...taken);
        claimed.push(...taken);
      }
      if (error) {
        if (!isColumnMissing(error)) throw error;
        tournamentDebugError('generate.claim.column-missing', error, {});
        break;
      }
      if (got.length < chunk.length) throw new OwnerError(busyMessage);
    }
    return await run();
  } finally {
    for (let start = 0; start < claimed.length; start += CHUNK) {
      const { error } = await db
        .from('tournament_fixtures')
        .update({ generation_claimed_at: null })
        .in('id', claimed.slice(start, start + CHUNK))
        .eq('generation_claimed_at', stamp);
      // It expires by itself, so a failed release must not hide the run's result.
      if (error) tournamentDebugError('generate.claim.release-failed', error, {});
    }
  }
}
