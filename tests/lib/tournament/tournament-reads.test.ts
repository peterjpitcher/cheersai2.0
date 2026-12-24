import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveFixtureContentStatuses, getPublishedPlacements, getTournamentsByAccount } from '@/lib/tournament/queries';
import type { TournamentFixture } from '@/types/tournament';

// A failed read must never look like "no fixtures", "not posted" or "ready to
// generate": each of those invites a duplicate post.

function client(failing: string, rows: Record<string, unknown[]> = {}): SupabaseClient {
  return {
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        in: () => builder,
        is: () => builder,
        contains: () => builder,
        order: () => builder,
        limit: () => builder,
        then: (resolve: (value: unknown) => unknown) =>
          resolve(
            table === failing
              ? { data: null, error: { message: 'connection reset' } }
              : { data: rows[table] ?? [], error: null },
          ),
      };
      return builder;
    },
  } as unknown as SupabaseClient;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('tournament reads', () => {
  it('does not count fixtures as none when they cannot be read', async () => {
    const db = client('tournament_fixtures', { tournaments: [{ id: 't1' }] });
    await expect(getTournamentsByAccount(db, 'a1')).rejects.toMatchObject({ name: 'ReadError' });
  });

  it('does not read a post as unpublished when its jobs cannot be read', async () => {
    const db = client('publish_jobs', { content_items: [{ id: 'c1', platform: 'facebook', placement: 'feed', status: 'scheduled' }] });
    await expect(getPublishedPlacements(db, 'f1', 'a1')).rejects.toMatchObject({ name: 'ReadError' });
  });

  it('does not show a fixture as ready when its posts cannot be read', async () => {
    const fixtures = [{ id: 'f1', contentGenerated: true }] as TournamentFixture[];
    await expect(deriveFixtureContentStatuses(client('content_items'), fixtures, 'a1')).rejects.toMatchObject({ name: 'ReadError' });
  });
});
