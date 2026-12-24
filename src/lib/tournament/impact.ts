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
  deleted_at?: string | null;
  prompt_context: Record<string, unknown> | null;
}

export interface Affected {
  /** Unsent posts that are on the planner. */
  live: AffectedPost[];
  /** Unsent posts in the Trash, which could be restored with old details. */
  binned: AffectedPost[];
}

export interface Confirmation {
  title: string;
  description: string;
  confirmLabel: string;
  /** The posts the question was about, sent back with a yes. */
  postIds: string[];
}

/** The owner's answer to a question about posts. */
export interface Agreement {
  confirmed?: boolean;
  /** The posts the owner said yes about. */
  postIds?: string[];
  /** The owner asked for the posts to be replaced, so there is nothing to ask. */
  replacing?: boolean;
}

/** A yes counts only for exactly the posts that were listed. */
export function isAgreed(ids: string[], { confirmed, postIds, replacing }: Agreement): boolean {
  if (replacing) return true;
  if (!confirmed || !postIds || postIds.length !== ids.length) return false;
  const listed = new Set(postIds);
  return ids.every((id) => listed.has(id));
}

/** The posts of these games that have not gone out and are not being sent. */
export async function affectedPosts(db: SupabaseClient, accountId: string, fixtureIds: string[]): Promise<Affected> {
  const found = new Map<string, AffectedPost>();
  for (const fixtureId of fixtureIds) {
    for (const item of await findContentCoveringFixture(db, accountId, fixtureId, { includeDeleted: true })) {
      found.set(item.id, item);
    }
  }
  return notSent(db, accountId, [...found.values()]);
}

/** The same, for every game of a tournament. */
export async function affectedTournamentPosts(db: SupabaseClient, accountId: string, tournamentId: string): Promise<Affected> {
  const read = await readAll<AffectedPost>((from, to) => db
    .from('content_items')
    .select('id, platform, placement, status, scheduled_for, deleted_at, prompt_context')
    .eq('account_id', accountId)
    .contains('prompt_context', { source: 'tournament', tournament_id: tournamentId })
    .order('id', { ascending: true })
    .range(from, to));
  if (read.error) throw read.error;
  return notSent(db, accountId, read.data);
}

async function notSent(db: SupabaseClient, accountId: string, posts: AffectedPost[]): Promise<Affected> {
  const sent = posts.length ? await postIdsWithSentJobs(db, posts.map((post) => post.id), accountId) : new Set<string>();
  const unsent = posts.filter((post) =>
    !sent.has(post.id) && !isPublishedContentStatus(post.status) && !isInFlightStatus(post.status));
  return { live: unsent.filter((post) => !post.deleted_at), binned: unsent.filter((post) => post.deleted_at) };
}

export function idsOf({ live, binned }: Affected): string[] {
  return [...live, ...binned].map((post) => post.id);
}

export function countPosts(count: number): string {
  return `${count} unsent post${count === 1 ? '' : 's'}`;
}

function inTrash(count: number): string {
  return `${count} post${count === 1 ? '' : 's'} in the Trash`;
}

/** A running count of what a change did to posts, kept by the caller so a later failure can say it. */
export interface Removed {
  live: number;
  binned: number;
  /** Posts that had started sending, so were left as they are. */
  started: number;
}

export function nothingRemoved(): Removed {
  return { live: 0, binned: 0, started: 0 };
}

export function startedSentence(count: number): string {
  return count ? `${count} post${count === 1 ? '' : 's'} had already started sending and may show the old details.` : '';
}

/** What happened to posts that were to be removed, in one line. */
export function removedSummary({ live, binned, started }: Removed): string {
  return [
    live ? `${countPosts(live)} removed.` : '',
    binned ? `${inTrash(binned)} deleted for good.` : '',
    startedSentence(started),
  ].filter(Boolean).join(' ');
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
  replace: { verb: 'Replace', outcome: 'will be removed. New ones are made straight away for any other games still showing on the days affected.' },
} as const;

/** The question asked before a change that stops posts going out, naming each one. */
export function confirmationFor(affected: Affected, effect: keyof typeof EFFECTS): Confirmation {
  const { verb, outcome } = EFFECTS[effect];
  const { live, binned } = affected;
  const sentences = [
    live.length ? `These posts ${outcome} ${live.map(describePost).join('; ')}.` : '',
    binned.length
      ? `${inTrash(binned.length)} will be deleted for good, so old details cannot be restored: ${binned.map(describePost).join('; ')}.`
      : '',
    'Posts already published are not touched.',
  ];
  return {
    title: live.length ? `${verb} ${countPosts(live.length)}?` : `Delete ${inTrash(binned.length)} for good?`,
    description: sentences.filter(Boolean).join(' '),
    confirmLabel: 'Save changes',
    postIds: idsOf(affected),
  };
}
