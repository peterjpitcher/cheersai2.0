import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { filteringDb } from '../../../tests/helpers/filtering-db';

import { deriveFixtureContentStatuses, getPublishedPlacements } from './queries';
import type { TournamentFixture } from '@/types/tournament';

function createBuilder(
  result: unknown,
  calls: Array<{ method: string; column: string; value: unknown }>,
) {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  Object.assign(builder, {
    select: vi.fn(chain),
    eq: vi.fn((column: string, value: unknown) => {
      calls.push({ method: 'eq', column, value });
      return builder;
    }),
    in: vi.fn((column: string, value: unknown) => {
      calls.push({ method: 'in', column, value });
      return builder;
    }),
    is: vi.fn((column: string, value: unknown) => {
      calls.push({ method: 'is', column, value });
      return builder;
    }),
    contains: vi.fn(chain),
    limit: vi.fn(chain),
    then: (resolve: (value: unknown) => void) => Promise.resolve(result).then(resolve),
  });
  return builder;
}

describe('getPublishedPlacements', () => {
  const item = (id: string, placement: string, status: string, over: Record<string, unknown> = {}) => ({
    id, account_id: 'acct-1', platform: 'facebook', placement, status, deleted_at: null,
    prompt_context: { source: 'tournament', tournament_fixture_id: 'fixture-1' }, ...over,
  });

  it('counts a post that went out, is going out or may have, in the Trash or not', async () => {
    const db = filteringDb({
      content_items: [
        item('sent', 'feed', 'posted', { deleted_at: '2027-01-01T00:00:00Z' }),
        item('going', 'story', 'publishing'),
        item('job', 'reel', 'scheduled'),
        item('waiting', 'other', 'scheduled'),
      ],
      publish_jobs: [{ content_item_id: 'job', status: 'succeeded' }, { content_item_id: 'waiting', status: 'queued' }],
      platform_send_jobs: [], gbp_posts: [],
    });

    const placements = await getPublishedPlacements(db.client as never, 'fixture-1', 'acct-1');

    expect(placements).toEqual(new Set(['facebook:feed', 'facebook:story', 'facebook:reel']));
  });
});

describe('deriveFixtureContentStatuses', () => {
  it('ignores trashed tournament content when deriving fixture status', async () => {
    const calls: Array<{ method: string; column: string; value: unknown }> = [];
    const from = vi.fn(() => createBuilder({ data: [], error: null }, calls));

    const fixture = {
      id: 'fixture-1',
      contentGenerated: true,
      showing: true,
      teamsConfirmed: true,
    } as TournamentFixture;

    const statuses = await deriveFixtureContentStatuses(
      { from } as unknown as SupabaseClient,
      [fixture],
      'acct-1',
    );

    expect(statuses.get('fixture-1')).toBe('ready');
    expect(calls).toContainEqual({ method: 'is', column: 'deleted_at', value: null });
  });

  it('treats legacy posted content as published', async () => {
    const calls: Array<{ method: string; column: string; value: unknown }> = [];
    const from = vi.fn(() => createBuilder({
      data: [
        {
          id: 'content-1',
          status: 'posted',
          scheduled_for: '2026-06-27T19:00:00+00:00',
          prompt_context: {
            source: 'tournament',
            tournament_fixture_id: 'fixture-1',
          },
        },
        {
          id: 'content-2',
          status: 'succeeded',
          scheduled_for: '2026-06-27T19:00:00+00:00',
          prompt_context: {
            source: 'tournament',
            tournament_fixture_id: 'fixture-1',
          },
        },
      ],
      error: null,
    }, calls));

    const fixture = {
      id: 'fixture-1',
      contentGenerated: true,
      showing: true,
      teamsConfirmed: true,
    } as TournamentFixture;

    const statuses = await deriveFixtureContentStatuses(
      { from } as unknown as SupabaseClient,
      [fixture],
      'acct-1',
    );

    expect(statuses.get('fixture-1')).toBe('published');
  });
});

describe('deriveFixtureContentStatuses with match-day round-ups', () => {
  it('counts a round-up towards every game it lists, not only its lead fixture', async () => {
    const calls: Array<{ method: string; column: string; value: unknown }> = [];
    const from = vi.fn(() => createBuilder({
      data: [
        {
          id: 'roundup-feed',
          status: 'scheduled',
          scheduled_for: '2099-11-04T11:40:00+00:00',
          prompt_context: {
            source: 'tournament',
            tournament_fixture_id: 'fixture-1',
            roundup_fixture_ids: ['fixture-1', 'fixture-2', 'fixture-3'],
          },
        },
      ],
      error: null,
    }, calls));

    const fixtures = ['fixture-1', 'fixture-2', 'fixture-3', 'fixture-4'].map((id) => ({
      id,
      contentGenerated: true,
      showing: true,
      teamsConfirmed: true,
    }) as TournamentFixture);

    const statuses = await deriveFixtureContentStatuses({ from } as unknown as SupabaseClient, fixtures, 'acct-1');

    expect(statuses.get('fixture-1')).toBe('scheduled');
    expect(statuses.get('fixture-2')).toBe('scheduled');
    expect(statuses.get('fixture-3')).toBe('scheduled');
    expect(statuses.get('fixture-4')).toBe('ready');
  });
});
