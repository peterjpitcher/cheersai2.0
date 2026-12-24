/**
 * The owner emails: one per brand per run, listing every post that did not go
 * out and any connection that needs reconnecting or is about to. Each notice is claimed before
 * sending, so two runs cannot both tell the same news. Server only.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { env } from '@/env';
import { sendEmail } from '@/lib/email/resend';
import {
  connectionEmail,
  loadPendingConnections,
  PROVIDERS,
  raiseMissingConnectionNotices,
  type PendingConnection,
} from '@/lib/notifications/connection-alerts';
import {
  claimEmail,
  emailIdempotencyKey,
  escapeHtml,
  loadRecipient,
  markEmailOff,
  settleEmail,
  type NoticeRow,
} from '@/lib/notifications/email-once';
import {
  expiringLine,
  expiryEmail,
  loadPendingExpiries,
  type ExpiringSignIn,
} from '@/lib/notifications/expiry-alerts';
import { failureEmail, loadRecentFailures, NAMES, prepareFailure, type PostFailure } from '@/lib/notifications/post-failures';

/**
 * No new failure is prepared, and no new email started, after these, so a run
 * finishes inside its time limit. Whatever is left counts as an error, so the
 * run fails visibly, and the next run picks it up.
 */
const PREPARE_BUDGET_MS = 25_000;
const SEND_BUDGET_MS = 45_000;

export interface FailureSweep {
  processed: number;
  emailed: number;
  skipped: number;
  errors: number;
}
export interface ConnectionSweep {
  processed: number;
  emailed: number;
  errors: number;
}

interface Item {
  accountId: string;
  notice: NoticeRow;
  failure?: PostFailure;
  provider?: string;
  expiry?: ExpiringSignIn;
}

function failureLine(failure: PostFailure): string {
  const name = NAMES[failure.platform];
  const link = `${env.client.NEXT_PUBLIC_SITE_URL}/planner/${failure.contentId}`;
  const open = `<a href="${link}">Open the post</a>`;
  if (failure.outcome === 'unconfirmed') {
    return `<strong>${name}</strong>: we could not confirm a post arrived, and have not sent it again. Check ${name}, then ${open} to tell us.`;
  }
  const what = failure.outcome === 'rejected' ? 'Google rejected a post.' : 'a post was not published.';
  return `<strong>${name}</strong>: ${what} ${failure.reason ? `${escapeHtml(failure.reason)} ` : ''}${open}.`;
}

function ownerEmail(items: Item[], displayName: string | null): { subject: string; html: string } {
  const failures = items.flatMap((item) => (item.failure ? [item.failure] : []));
  const providers = items.flatMap((item) => (item.provider ? [item.provider] : []));
  const expiring = items.flatMap((item) => (item.expiry ? [item.expiry] : []));
  if (items.length === 1) {
    if (failures.length) return failureEmail(failures[0]!, displayName);
    return expiring.length ? expiryEmail(expiring[0]!, displayName) : connectionEmail(providers[0]!, displayName);
  }

  const label = providers.length === 1 ? (PROVIDERS[providers[0]!] ?? 'social account') : 'accounts';
  const posts =
    failures.length > 1
      ? `${failures.length} posts need your attention`
      : failures[0]?.outcome === 'failed'
        ? 'a post was not published'
        : 'a post needs your attention';
  const subject = !providers.length
    ? failures.length
      ? posts
      : 'Reconnect your accounts before they run out'
    : `Reconnect your ${label}: ${failures.length ? posts : 'posts cannot go out'}`;
  const reconnect = providers.map(
    (provider) =>
      `<p>Cheers can no longer use your <strong>${PROVIDERS[provider] ?? 'social account'}</strong> connection, so posts to it will fail until it is reconnected.</p>`,
  );
  const link = `${env.client.NEXT_PUBLIC_SITE_URL}/connections`;
  const html = [
    `<p>${escapeHtml(displayName ? `Hi ${displayName},` : 'Hi,')}</p>`,
    ...reconnect,
    ...expiring.map((expiry) => `<p>${expiringLine(expiry)}</p>`),
    ...(providers.length || expiring.length ? [`<p><a href="${link}">Reconnect on the Connections page</a></p>`] : []),
    ...(failures.length ? [`<ul>${failures.map((failure) => `<li>${failureLine(failure)}</li>`).join('')}</ul>`] : []),
    '<p>Cheers by Orange Jelly</p>',
  ].join('\n');
  return { subject, html };
}

type Outcome = 'emailed' | 'skipped' | 'error';

/** Sends one brand's news, and says what became of each item. */
async function tellBrand(db: SupabaseClient, accountId: string, items: Item[]): Promise<Map<Item, Outcome>> {
  const outcomes = new Map<Item, Outcome>();
  const claimed: Item[] = [];
  let to: string | null = null;
  let displayName: string | null = null;

  for (const preference of ['emailFailures', 'emailConnections'] as const) {
    const wanted = items.filter((item) => Boolean(item.failure) === (preference === 'emailFailures'));
    if (!wanted.length) continue;
    const recipient = await loadRecipient(db, accountId, preference);
    for (const item of wanted) {
      if (!recipient) {
        outcomes.set(item, 'error');
      } else if (!recipient.email || !recipient.wantsEmail) {
        await markEmailOff(db, accountId, item.notice);
        outcomes.set(item, 'skipped');
      } else {
        to = recipient.email;
        displayName = recipient.displayName;
        const claim = await claimEmail(db, accountId, item.notice);
        if (claim === 'claimed') claimed.push(item);
        else outcomes.set(item, claim === 'failed' ? 'error' : 'skipped');
      }
    }
  }
  if (!claimed.length || !to) return outcomes;

  let sent = true;
  try {
    await sendEmail({
      to,
      ...ownerEmail(claimed, displayName),
      required: true,
      idempotencyKey: emailIdempotencyKey(claimed.map((item) => item.notice.id)),
    });
  } catch (error) {
    sent = false;
    console.error('[notifications] could not send an owner email', error instanceof Error ? error.message : error);
  }
  for (const item of claimed) {
    await settleEmail(db, accountId, item.notice, sent);
    outcomes.set(item, sent ? 'emailed' : 'error');
  }
  return outcomes;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Safe to run any number of times. A read that fails stops only its own half. */
export async function tellOwners(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ posts: FailureSweep | { error: string }; connections: ConnectionSweep | { error: string } }> {
  const started = Date.now();
  const items: Item[] = [];

  let posts: FailureSweep | { error: string };
  try {
    const failures = await loadRecentFailures(db, now);
    const sweep: FailureSweep = { processed: failures.length, emailed: 0, skipped: 0, errors: 0 };
    posts = sweep;
    for (const [index, failure] of failures.entries()) {
      // The operator copy is sent here, so there is a time limit here too.
      if (Date.now() - started > PREPARE_BUDGET_MS) {
        sweep.errors += failures.length - index;
        console.error(`[notifications] out of time with ${failures.length - index} failures not looked at`);
        break;
      }
      try {
        const prepared = await prepareFailure(db, failure);
        if (prepared.failed) sweep.errors += 1;
        if (prepared.notice) items.push({ accountId: failure.accountId, notice: prepared.notice, failure });
        else if (!prepared.failed) sweep.skipped += 1;
      } catch (error) {
        sweep.errors += 1;
        console.error(`[notifications] could not prepare job ${failure.jobId}`, message(error));
      }
    }
  } catch (error) {
    console.error('[notifications] failed posts could not be read', message(error));
    posts = { error: message(error) };
  }

  let connections: ConnectionSweep | { error: string };
  try {
    const missing = await raiseMissingConnectionNotices(db);
    const loaded = await loadPendingConnections(db, now);
    connections = { processed: loaded.processed, emailed: 0, errors: missing.errors + loaded.errors };
    for (const pending of loaded.pending as PendingConnection[]) items.push(pending);
  } catch (error) {
    console.error('[notifications] broken connections could not be read', message(error));
    connections = { error: message(error) };
  }

  // Read apart, so a failure here never holds back the broken connection news.
  if (!('error' in connections)) {
    try {
      const expiring = await loadPendingExpiries(db, now);
      connections.processed += expiring.pending.length;
      connections.errors += expiring.errors;
      items.push(...expiring.pending);
    } catch (error) {
      console.error('[notifications] expiring connections could not be read', message(error));
      connections.errors += 1;
    }
  }

  const byBrand = new Map<string, Item[]>();
  for (const item of items) byBrand.set(item.accountId, [...(byBrand.get(item.accountId) ?? []), item]);

  const count = (item: Item, outcome: Outcome) => {
    const sweep = item.failure ? posts : connections;
    if ('error' in sweep) return;
    if (outcome === 'emailed') sweep.emailed += 1;
    else if (outcome === 'error') sweep.errors += 1;
    else if (item.failure) (sweep as FailureSweep).skipped += 1;
  };
  for (const [accountId, brandItems] of byBrand) {
    if (Date.now() - started > SEND_BUDGET_MS) {
      console.error(`[notifications] out of time before telling brand ${accountId}`);
      for (const item of brandItems) count(item, 'error');
      continue;
    }
    try {
      for (const [item, outcome] of await tellBrand(db, accountId, brandItems)) count(item, outcome);
    } catch (error) {
      console.error(`[notifications] could not tell brand ${accountId}`, message(error));
      for (const item of brandItems) count(item, 'error');
    }
  }
  return { posts, connections };
}
