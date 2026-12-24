import type { SupabaseClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';

import { postIdsWithSentJobs } from '@/lib/content/sent-posts';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { readAll } from '@/lib/supabase/paged';
import { findContentCoveringFixture } from './content-freshness';
import { isInFlightStatus, isPublishedContentStatus } from './published-status';

export interface AffectedPost {
  id: string;
  platform: string | null;
  placement: string | null;
  status: string;
  scheduled_for: string | null;
}

export interface Confirmation {
  title: string;
  description: string;
  confirmLabel: string;
}

/** The posts of these games that have not gone out and are not being sent. */
export async function unsentPosts(db: SupabaseClient, accountId: string, fixtureIds: string[]): Promise<AffectedPost[]> {
  const found = new Map<string, AffectedPost>();
  for (const fixtureId of fixtureIds) {
    for (const item of await findContentCoveringFixture(db, accountId, fixtureId)) found.set(item.id, item);
  }
  return notSent(db, accountId, [...found.values()]);
}

/** The same, for every game of a tournament. */
export async function unsentTournamentPosts(db: SupabaseClient, accountId: string, tournamentId: string): Promise<AffectedPost[]> {
  const read = await readAll<AffectedPost>((from, to) => db
    .from('content_items')
    .select('id, platform, placement, status, scheduled_for')
    .eq('account_id', accountId)
    .is('deleted_at', null)
    .contains('prompt_context', { source: 'tournament', tournament_id: tournamentId })
    .order('id', { ascending: true })
    .range(from, to));
  if (read.error) throw read.error;
  return notSent(db, accountId, read.data);
}

async function notSent(db: SupabaseClient, accountId: string, posts: AffectedPost[]): Promise<AffectedPost[]> {
  if (!posts.length) return [];
  const sent = await postIdsWithSentJobs(db, posts.map((post) => post.id), accountId);
  return posts.filter((post) =>
    !sent.has(post.id) && !isPublishedContentStatus(post.status) && !isInFlightStatus(post.status));
}

export function countPosts(count: number): string {
  return `${count} unsent post${count === 1 ? '' : 's'}`;
}

function describePost(post: AffectedPost): string {
  const channel = post.platform === 'instagram' ? 'Instagram' : 'Facebook';
  const kind = post.placement === 'story' ? 'story' : 'post';
  const when = post.scheduled_for
    ? DateTime.fromISO(post.scheduled_for, { zone: DEFAULT_TIMEZONE }).toFormat('ccc d LLL, HH:mm')
    : 'no time set';
  return `${channel} ${kind} (${when})`;
}

const EFFECTS = {
  remove: { verb: 'Remove', outcome: 'will be removed. You can generate new ones afterwards.' },
  hold: { verb: 'Hold', outcome: 'will be held back and not sent until you generate them again.' },
} as const;

/** The question asked before a change that stops posts going out, naming each one. */
export function confirmationFor(posts: AffectedPost[], effect: keyof typeof EFFECTS): Confirmation {
  const { verb, outcome } = EFFECTS[effect];
  return {
    title: `${verb} ${countPosts(posts.length)}?`,
    description: `These posts ${outcome} ${posts.map(describePost).join('; ')}. Posts already published are not touched.`,
    confirmLabel: 'Save changes',
  };
}
