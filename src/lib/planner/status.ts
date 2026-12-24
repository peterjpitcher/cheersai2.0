/**
 * The one place a post's status gets its name. Calendar tiles, list rows, the
 * drawer and the post page all resolve the status here and show the same chip.
 */

export type DisplayStatus =
  | 'draft'
  | 'scheduled'
  | 'queued'
  | 'publishing'
  | 'posted'
  | 'failed'
  | 'held'
  | 'unconfirmed';

/** What the sender's job says that the post's own status does not. */
export type SendHoldState = 'held' | 'unconfirmed';

export const STATUS_LABELS: Record<DisplayStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  queued: 'Queued',
  publishing: 'Publishing',
  posted: 'Posted',
  failed: 'Failed',
  held: 'Held',
  unconfirmed: 'Could not confirm',
};

const STORED: Record<string, DisplayStatus> = {
  draft: 'draft',
  review: 'scheduled',
  approved: 'scheduled',
  scheduled: 'scheduled',
  queued: 'queued',
  publishing: 'publishing',
  posted: 'posted',
  published: 'posted',
  failed: 'failed',
};

/**
 * Which hold applies to a post in this state. An old job says nothing about a
 * post that has since gone out, so the post's own status decides.
 */
export function holdFor(status: string, held: boolean, unconfirmed: boolean, appSent = false): SendHoldState | null {
  const shown = STORED[status];
  const waiting = shown === 'scheduled' || shown === 'queued';
  if (held && waiting) return 'held';
  // LinkedIn and Pinterest leave the post as it was: only their send job says.
  if (unconfirmed && (shown === 'publishing' || (appSent && waiting))) return 'unconfirmed';
  return null;
}

/** A held job only matters while the post is still waiting, an unconfirmed one until it is answered. */
export function toDisplayStatus(status: string, hold?: SendHoldState | null): DisplayStatus {
  const shown = STORED[status] ?? 'draft';
  if (hold === 'held' && (shown === 'scheduled' || shown === 'queued')) return 'held';
  if (hold === 'unconfirmed' && (shown === 'publishing' || shown === 'scheduled' || shown === 'queued')) return 'unconfirmed';
  return shown;
}
