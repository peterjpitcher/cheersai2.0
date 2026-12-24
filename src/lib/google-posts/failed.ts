/**
 * When a Google post needs its owner. The failure email, the failed count and
 * the failed list all use this, so they cannot disagree.
 */

/** Set when a person has dealt with a post that cannot be tried again. */
export const DISMISSED_REASON = 'skipped_by_person';

/** The states a problem can be in: read these, then ask `googleProblem`. */
export const GOOGLE_PROBLEM_STATES = ['failed', 'uncertain', 'skipped', 'sent'] as const;

export interface GoogleProblemRow {
  state: string;
  google_state?: string | null;
  hold_reason?: string | null;
}

export type GoogleProblem = 'failed' | 'unconfirmed' | 'rejected';

/**
 * Ways off the list: a failed post is tried again or skipped; a late, unconfirmed
 * or rejected one is skipped; deleting the post removes any of them.
 */
export function googleProblem(row: GoogleProblemRow): GoogleProblem | null {
  if (row.hold_reason === DISMISSED_REASON) return null;
  if (row.state === 'failed') return 'failed';
  if (row.state === 'uncertain') return 'unconfirmed';
  if (row.state === 'skipped') return row.hold_reason === 'too_late' ? 'failed' : null;
  if (row.state === 'sent') return row.google_state === 'REJECTED' ? 'rejected' : null;
  return null;
}
