/**
 * Content lifecycle state machine.
 * Says which moves between content statuses are allowed.
 */

import type { ContentStatus } from '@/types/content';

/**
 * Valid transitions map for the content lifecycle.
 * Terminal state: published (no outgoing transitions).
 * Recovery: failed -> queued (retry re-queues).
 */
export const VALID_TRANSITIONS: Record<ContentStatus, ContentStatus[]> = {
  draft: ['review'],
  review: ['approved', 'draft'],
  approved: ['scheduled', 'queued'],
  scheduled: ['queued'],
  queued: ['publishing'],
  publishing: ['published', 'failed'],
  published: [],
  posted: [],
  failed: ['queued'],
};

/** Check whether a transition from one status to another is allowed. */
export function canTransition(from: ContentStatus, to: ContentStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}
