/**
 * Sending LinkedIn and Pinterest posts
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, design point 4). Server
 * only; service-role client, every query scoped by account_id. Called from the
 * platform-send cron, apart from publish-scheduler, so a problem here can never
 * delay Facebook or Instagram. The mechanics follow src/lib/google-posts/send.ts.
 *
 * A job is due when it is `pending`, its backoff is empty or past and its
 * content item's CURRENT scheduled time has passed. A pending job whose post is
 * gone, binned or no longer scheduled is removed; the create phase makes a new
 * one if the post is scheduled again.
 *
 * A platform with no registered sender is left alone: the job stays pending.
 *
 * Every check (post, switch, connection, billing hold, wording, images, token)
 * runs BEFORE the claim, and the claim is made immediately before the request.
 * Every state change is a compare-and-set on the state it expects.
 *
 * A request whose answer was lost, a sender that threw and a claim left behind
 * by a crashed run are all `uncertain`, and are never re-sent automatically.
 *
 * Nothing logged here holds a token, a signed URL or the post's text.
 */

import { isBillingEnforcementEnabled } from '@/lib/billing/enforcement';
import { can } from '@/lib/billing/entitlement';
import { getBrandEntitlement } from '@/lib/billing/entitlement-server';
import { MEDIA_BUCKET } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { raisePlatformAlert, type PlatformAlertKind } from '@/lib/platform-send/alerts';
import { checkPlatformBrand, type PlatformSendBrand } from '@/lib/platform-send/brands';
import type { PlatformSendDeps } from '@/lib/platform-send/deps';
import { ReconnectNeededError } from '@/lib/platform-send/errors';
import {
  ENTITLEMENT_HOLD,
  PLATFORM_SEND_COLUMNS,
  PLATFORM_SEND_REASONS,
  type PlatformSendJobRow,
  type PlatformSendReason,
  type PlatformSendState,
  type SendPlatform,
} from '@/lib/platform-send/model';
import type { PlatformSender, SendResult } from '@/lib/platform-send/senders';

const logger = createLogger('platform-send');

/** Jobs sent per brand per run. */
export const SEND_BATCH = 5;
/** Sends tried before giving up as failed. */
export const MAX_SEND_ATTEMPTS = 5;
/** Later than this after the post's time (a cron outage), a job is failed. */
export const LATE_LIMIT_MS = 24 * 60 * 60 * 1000;
/** A claim older than this is treated as uncertain. */
export const STALE_CLAIM_MS = 5 * 60 * 1000;
/** How long one sender call may take. */
export const SEND_TIMEOUT_MS = 20_000;
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const BACKOFF_BASE_MS = 60 * 1000;
const BACKOFF_CAP_MS = 30 * 60 * 1000;
/** Pending or held jobs read per brand per run, earliest first. */
const SCAN_LIMIT = 500;
/** Ids per `in` filter, so a request URL stays short. */
const IN_CHUNK = 100;
const REASON_LIMIT = 500;

export interface PlatformSendSummary {
  sent: number;
  held: number;
  released: number;
  removed: number;
  failed: number;
  retrying: number;
  uncertain: number;
  alerts: number;
  errors: number;
}

export function emptyPlatformSendSummary(): PlatformSendSummary {
  return { sent: 0, held: 0, released: 0, removed: 0, failed: 0, retrying: 0, uncertain: 0, alerts: 0, errors: 0 };
}

interface ItemRow {
  id: string;
  status: string;
  scheduled_for: string | null;
  deleted_at: string | null;
}

interface RunContext {
  deps: PlatformSendDeps;
  accountId: string;
  summary: PlatformSendSummary;
  /** Absolute time (ms, on deps.now()) by which no new request may start. */
  deadline: number;
  /** Platforms to leave for the rest of this run (their connection needs a person). */
  stopped: Set<SendPlatform>;
  /** One token per platform connection per run. */
  tokens: Map<string, Promise<string>>;
  /** Whether the brand may publish, asked once per run. */
  publishing: Promise<'allowed' | 'held' | 'unknown'> | null;
}

/** Exponential backoff with jitter: about 1, 2, 4, 8 then 16 minutes, never more than 30. */
export function backoffMs(attempt: number, random: () => number): number {
  const base = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + 0.4 * random()));
}

const iso = (ms: number): string => new Date(ms).toISOString();
const nowMs = (ctx: RunContext): number => ctx.deps.now().getTime();

function logError(ctx: RunContext, message: string, error: unknown, context: Record<string, unknown> = {}): void {
  ctx.summary.errors += 1;
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';
  logger.error(message, new Error(text), { accountId: ctx.accountId, ...context });
}

/** Changes a job only if it is still in `from`. True when this run made the change. */
async function transition(
  ctx: RunContext,
  job: Pick<PlatformSendJobRow, 'id'>,
  from: PlatformSendState,
  patch: Record<string, unknown>,
  { unchangedSince }: { unchangedSince?: string } = {},
): Promise<boolean> {
  let query = ctx.deps.db
    .from('platform_send_jobs')
    .update({ updated_at: iso(nowMs(ctx)), ...patch })
    .eq('id', job.id)
    .eq('account_id', ctx.accountId)
    .eq('state', from);
  if (unchangedSince) query = query.eq('updated_at', unchangedSince);
  const { data, error } = await query.select('id');
  if (error) {
    logError(ctx, 'could not update a send job', error.message, { jobId: job.id, from, to: patch.state ?? from });
    return false;
  }
  return Array.isArray(data) && data.length === 1;
}

/** The audit log never stops or undoes a send. */
async function audit(
  ctx: RunContext,
  job: PlatformSendJobRow,
  operationType: 'publish_attempt' | 'publish_success' | 'publish_failure' | 'publish_retry',
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    await ctx.deps.audit({
      accountId: ctx.accountId,
      operationType,
      resourceType: 'platform_send_job',
      resourceId: job.id,
      details: { platform: job.platform, contentItemId: job.content_item_id, ...details },
    });
  } catch (error) {
    logError(ctx, 'could not write the publish audit log', error, { jobId: job.id });
  }
}

async function alert(ctx: RunContext, job: PlatformSendJobRow, kind: PlatformAlertKind, body: string, since: string): Promise<void> {
  const result = await raisePlatformAlert(ctx.deps.db, {
    accountId: ctx.accountId,
    jobId: job.id,
    platform: job.platform,
    kind,
    body,
    since,
  });
  if (result === 'raised') ctx.summary.alerts += 1;
  if (result === 'failed') logError(ctx, 'could not record an alert', 'notification insert failed', { jobId: job.id, kind });
}

/** Sets the content item's status; `onlyFrom` protects a post a person has since changed. */
async function setContentStatus(ctx: RunContext, job: PlatformSendJobRow, status: 'posted' | 'failed', onlyFrom?: string): Promise<void> {
  let query = ctx.deps.db
    .from('content_items')
    .update({ status, updated_at: iso(nowMs(ctx)) })
    .eq('account_id', ctx.accountId)
    .eq('id', job.content_item_id);
  if (onlyFrom) query = query.eq('status', onlyFrom);
  const { error } = await query;
  if (error) logError(ctx, 'could not update a post status', error.message, { jobId: job.id, status });
}

async function fail(
  ctx: RunContext,
  job: PlatformSendJobRow,
  from: PlatformSendState,
  {
    code,
    message,
    alertKind,
    since,
  }: { code: string; message: string; alertKind: PlatformAlertKind | null; since: string },
): Promise<void> {
  const done = await transition(ctx, job, from, {
    state: 'failed',
    error_code: code,
    last_error: message,
    next_attempt_at: null,
    hold_reason: null,
  });
  if (!done) return;
  ctx.summary.failed += 1;
  await setContentStatus(ctx, job, 'failed', 'scheduled');
  await audit(ctx, job, 'publish_failure', { code });
  if (alertKind) await alert(ctx, job, alertKind, message, since);
}

function failWith(
  ctx: RunContext,
  job: PlatformSendJobRow,
  from: PlatformSendState,
  reason: PlatformSendReason,
  alertKind: PlatformAlertKind | null,
): Promise<void> {
  return fail(ctx, job, from, { code: reason, message: PLATFORM_SEND_REASONS[reason], alertKind, since: iso(nowMs(ctx)) });
}

/** Back to pending after a temporary problem, or failed once the attempts run out. */
async function retryLater(
  ctx: RunContext,
  job: PlatformSendJobRow,
  from: PlatformSendState,
  { code, message, attempts, retryAfterSeconds }: { code: string; message: string; attempts: number; retryAfterSeconds?: number },
): Promise<void> {
  if (attempts >= MAX_SEND_ATTEMPTS) {
    await fail(ctx, job, from, {
      code: 'still_failing',
      message: `${PLATFORM_SEND_REASONS.still_failing} ${message}`.slice(0, REASON_LIMIT),
      alertKind: 'failed',
      since: iso(nowMs(ctx)),
    });
    return;
  }
  const wait = Math.max(backoffMs(attempts, ctx.deps.random), (retryAfterSeconds ?? 0) * 1000);
  const done = await transition(ctx, job, from, {
    state: 'pending',
    attempts,
    claimed_at: null,
    next_attempt_at: iso(nowMs(ctx) + wait),
    error_code: code,
    last_error: message,
  });
  if (!done) return;
  ctx.summary.retrying += 1;
  await audit(ctx, job, 'publish_retry', { code, attempts });
}

async function markUncertain(ctx: RunContext, job: PlatformSendJobRow, detail: string, since: string): Promise<void> {
  const done = await transition(ctx, job, 'sending', {
    state: 'uncertain',
    error_code: 'cannot_confirm',
    last_error: detail,
    next_attempt_at: null,
  });
  if (!done) return;
  ctx.summary.uncertain += 1;
  await audit(ctx, job, 'publish_failure', { code: 'cannot_confirm' });
  await alert(ctx, job, 'unconfirmed', PLATFORM_SEND_REASONS.cannot_confirm, since);
}

/** Claimed jobs a run left behind (it crashed or timed out). */
async function sweepStaleClaims(ctx: RunContext): Promise<void> {
  const { data, error } = await ctx.deps.db
    .from('platform_send_jobs')
    .select(PLATFORM_SEND_COLUMNS)
    .eq('account_id', ctx.accountId)
    .eq('state', 'sending')
    .lt('claimed_at', iso(nowMs(ctx) - STALE_CLAIM_MS))
    .limit(20);
  if (error) {
    logError(ctx, 'could not read claimed send jobs', error.message);
    return;
  }
  for (const job of (data ?? []) as PlatformSendJobRow[]) {
    await markUncertain(ctx, job, PLATFORM_SEND_REASONS.cannot_confirm, job.claimed_at ?? job.updated_at);
  }
}

/**
 * The same rule the publish worker applies: with billing enforcement on, a
 * brand that may not publish has its posts held, and when that cannot be
 * checked the error is counted and due posts are sent. Posts already held stay
 * held until a check says the brand may publish.
 */
function publishingState(ctx: RunContext): Promise<'allowed' | 'held' | 'unknown'> {
  ctx.publishing ??= (async () => {
    try {
      if (!(await isBillingEnforcementEnabled(ctx.deps.db))) return 'allowed' as const;
      const state = await getBrandEntitlement(ctx.deps.db, ctx.accountId, ctx.deps.now());
      return can(state, 'publish') ? ('allowed' as const) : ('held' as const);
    } catch (error) {
      logError(ctx, 'could not check whether the brand may publish', error);
      return 'unknown' as const;
    }
  })();
  return ctx.publishing;
}

async function readJobs(ctx: RunContext, state: 'pending' | 'held'): Promise<PlatformSendJobRow[] | null> {
  const { data, error } = await ctx.deps.db
    .from('platform_send_jobs')
    .select(PLATFORM_SEND_COLUMNS)
    .eq('account_id', ctx.accountId)
    .eq('state', state)
    .order('scheduled_for', { ascending: true })
    .limit(SCAN_LIMIT);
  if (error) {
    logError(ctx, 'could not read send jobs', error.message, { state });
    return null;
  }
  return (data ?? []) as PlatformSendJobRow[];
}

async function readItems(ctx: RunContext, ids: string[]): Promise<Map<string, ItemRow> | null> {
  const items = new Map<string, ItemRow>();
  for (let start = 0; start < ids.length; start += IN_CHUNK) {
    const { data, error } = await ctx.deps.db
      .from('content_items')
      .select('id, status, scheduled_for, deleted_at')
      .eq('account_id', ctx.accountId)
      .in('id', ids.slice(start, start + IN_CHUNK));
    if (error) {
      logError(ctx, 'could not read the posts behind send jobs', error.message);
      return null;
    }
    for (const item of (data ?? []) as ItemRow[]) items.set(item.id, item);
  }
  return items;
}

const isSendable = (item: ItemRow | undefined): item is ItemRow & { scheduled_for: string } =>
  Boolean(item && !item.deleted_at && item.status === 'scheduled' && item.scheduled_for);

/**
 * Brings a pending job into line with its post: removed when the post may no
 * longer go out, retimed when it has moved. Returns the job's current self, or
 * null when it was removed.
 */
async function followPost(ctx: RunContext, job: PlatformSendJobRow, item: ItemRow | undefined): Promise<PlatformSendJobRow | null> {
  if (!isSendable(item)) {
    const { data, error } = await ctx.deps.db
      .from('platform_send_jobs')
      .delete()
      .eq('id', job.id)
      .eq('account_id', ctx.accountId)
      .eq('state', 'pending')
      .select('id');
    if (error) logError(ctx, 'could not remove a send job', error.message, { jobId: job.id });
    else if (data?.length) ctx.summary.removed += 1;
    return null;
  }
  if (Date.parse(item.scheduled_for) === Date.parse(job.scheduled_for)) return job;
  const updatedAt = iso(nowMs(ctx));
  // The same stamp is written and returned, so the claim that follows matches.
  const moved = await transition(ctx, job, 'pending', {
    scheduled_for: item.scheduled_for,
    next_attempt_at: null,
    updated_at: updatedAt,
  });
  return moved ? { ...job, scheduled_for: item.scheduled_for, next_attempt_at: null, updated_at: updatedAt } : null;
}

/**
 * Held jobs go back in the queue once the brand may publish again, but only for
 * a post still to come (as releaseHeldPublishJobs does): nothing out of date
 * goes out late.
 */
async function releaseHeld(ctx: RunContext): Promise<void> {
  const held = await readJobs(ctx, 'held');
  if (!held?.length || (await publishingState(ctx)) !== 'allowed') return;
  const items = await readItems(ctx, held.map((job) => job.content_item_id));
  if (!items) return;
  for (const job of held) {
    const item = items.get(job.content_item_id);
    if (!isSendable(item) || Date.parse(item.scheduled_for) <= nowMs(ctx)) continue;
    const done = await transition(ctx, job, 'held', {
      state: 'pending',
      hold_reason: null,
      next_attempt_at: null,
      scheduled_for: item.scheduled_for,
    });
    if (done) ctx.summary.released += 1;
  }
}

interface DueJob {
  job: PlatformSendJobRow;
  sender: PlatformSender;
}

async function findDue(ctx: RunContext): Promise<DueJob[]> {
  const pending = await readJobs(ctx, 'pending');
  if (!pending?.length) return [];
  const items = await readItems(ctx, pending.map((job) => job.content_item_id));
  if (!items) return [];

  const due: DueJob[] = [];
  const now = nowMs(ctx);
  for (const row of pending) {
    const job = await followPost(ctx, row, items.get(row.content_item_id));
    if (!job) continue;
    if (Date.parse(job.scheduled_for) > now) continue;
    if (job.next_attempt_at && Date.parse(job.next_attempt_at) > now) continue;
    const sender = ctx.deps.getSender(job.platform);
    if (sender) due.push({ job, sender });
  }
  return due.sort((a, b) => Date.parse(a.job.scheduled_for) - Date.parse(b.job.scheduled_for)).slice(0, SEND_BATCH);
}

type Content =
  | { ok: true; body: string; mediaUrls: string[]; options: Record<string, unknown> }
  | { ok: false; reason: 'no_content' | 'media_missing' }
  | { ok: false; reason: 'media_unavailable' };

interface AssetRow {
  id: string;
  storage_path: string;
  derived_variants: Record<string, unknown> | null;
  aspect_class?: string | null;
}

/**
 * Which stored file a platform is sent. LinkedIn gets the upload's prepared
 * JPEG in the frame nearest its own shape (landscape, else the 4:5 one), so a
 * wide photo is not cropped to portrait and an unusual file type never reaches
 * it. Pinterest gets the 2:3 pin size, or for an upload made before that size
 * existed the tallest one it has. Others get the same choice resolveMediaUrls
 * makes for a Meta feed post.
 */
function storedImage(asset: AssetRow, platform: SendPlatform): string {
  const derived = asset.derived_variants ?? {};
  const keys =
    platform === 'linkedin'
      ? [asset.aspect_class === 'landscape' ? 'landscape' : 'square']
      : platform === 'pinterest'
        ? ['pin', 'story', 'square', 'landscape']
        : ['feed', 'banner'];
  const chosen = keys.map((key) => derived[key]).find((value): value is string => typeof value === 'string' && value.length > 0);
  return chosen ?? asset.storage_path;
}

/**
 * The post's wording and signed image links. content_variants has no
 * account_id: it is reached only through a content item already read for this
 * brand. Images are read with the brand filter.
 */
async function loadContent(ctx: RunContext, contentItemId: string, platform: SendPlatform): Promise<Content> {
  const { db } = ctx.deps;
  const { data: variant, error } = await db
    .from('content_variants')
    .select('body, media_ids, preview_data')
    .eq('content_item_id', contentItemId)
    .maybeSingle<{ body: string | null; media_ids: string[] | null; preview_data: Record<string, unknown> | null }>();
  if (error) return { ok: false, reason: 'media_unavailable' };
  const body = variant?.body?.trim() ?? '';
  const mediaIds = variant?.media_ids ?? [];
  if (!body && !mediaIds.length) return { ok: false, reason: 'no_content' };

  const mediaUrls: string[] = [];
  if (mediaIds.length) {
    const { data: assets, error: assetsError } = await db
      .from('media_assets')
      .select('id, storage_path, derived_variants, aspect_class')
      .eq('account_id', ctx.accountId)
      .in('id', mediaIds);
    if (assetsError) return { ok: false, reason: 'media_unavailable' };
    const byId = new Map(
      ((assets ?? []) as AssetRow[]).map((asset) => [asset.id, asset]),
    );
    for (const mediaId of mediaIds) {
      const asset = byId.get(mediaId);
      if (!asset) return { ok: false, reason: 'media_missing' };
      const stored = storedImage(asset, platform);
      const path = stored.startsWith(`${MEDIA_BUCKET}/`) ? stored.slice(MEDIA_BUCKET.length + 1) : stored;
      const { data: signed, error: signError } = await db.storage.from(MEDIA_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
      if (signError || !signed?.signedUrl) return { ok: false, reason: 'media_unavailable' };
      mediaUrls.push(signed.signedUrl);
    }
  }
  return { ok: true, body, mediaUrls, options: variant?.preview_data ?? {} };
}

function accessToken(ctx: RunContext, connectionId: string, platform: SendPlatform): Promise<string> {
  let token = ctx.tokens.get(connectionId);
  if (!token) {
    token = ctx.deps.getAccessToken(connectionId, { accountId: ctx.accountId, platform });
    ctx.tokens.set(connectionId, token);
  }
  return token;
}

function renewToken(ctx: RunContext, connectionId: string, platform: SendPlatform): Promise<string> {
  const token = ctx.deps.getAccessToken(connectionId, { accountId: ctx.accountId, platform, forceRefresh: true });
  // Later jobs in this run use the new one.
  ctx.tokens.set(connectionId, token);
  return token;
}

/** Stops this platform for the run, marks the connection and fails the job with a reconnect alert. */
async function needsReconnect(
  ctx: RunContext,
  job: PlatformSendJobRow,
  from: PlatformSendState,
  { connectionId, detail, since }: { connectionId: string; detail: string; since: string },
): Promise<void> {
  ctx.stopped.add(job.platform);
  const { error } = await ctx.deps.db
    .from('social_connections')
    .update({ status: 'needs_action', updated_at: iso(nowMs(ctx)) })
    .eq('account_id', ctx.accountId)
    .eq('id', connectionId);
  if (error) logError(ctx, 'could not mark a connection as needing action', error.message, { jobId: job.id });
  await fail(ctx, job, from, {
    code: 'reconnect_needed',
    message: `${PLATFORM_SEND_REASONS.reconnect_needed} ${detail}`.trim().slice(0, REASON_LIMIT),
    alertKind: 'reconnect',
    since,
  });
}

/** A sender's own words, shortened and with the token taken out. */
function safeReason(reason: string, token: string): string {
  return (token ? reason.split(token).join('[removed]') : reason).slice(0, REASON_LIMIT);
}

async function sendOne(ctx: RunContext, { job: found, sender }: DueJob): Promise<void> {
  const { db } = ctx.deps;
  if (ctx.stopped.has(found.platform)) return;

  // The post, read again now.
  const items = await readItems(ctx, [found.content_item_id]);
  if (!items) return;
  const job = await followPost(ctx, found, items.get(found.content_item_id));
  if (!job || Date.parse(job.scheduled_for) > nowMs(ctx)) return;

  const check = await checkPlatformBrand(db, ctx.accountId, job.platform);
  if (!check.ok) {
    if (check.reason === 'switched_off') await failWith(ctx, job, 'pending', 'switched_off', null);
    else if (check.reason === 'connection_missing') await failWith(ctx, job, 'pending', 'connection_missing', 'reconnect');
    else logError(ctx, 'could not check the switch and connection', check.reason, { jobId: job.id });
    return;
  }

  const publishing = await publishingState(ctx);
  if (publishing === 'held') {
    const done = await transition(ctx, job, 'pending', { state: 'held', hold_reason: ENTITLEMENT_HOLD, next_attempt_at: null });
    if (done) {
      ctx.summary.held += 1;
      await alert(ctx, job, 'held', PLATFORM_SEND_REASONS.on_hold, job.updated_at);
    }
    return;
  }

  if (nowMs(ctx) - Date.parse(job.scheduled_for) > LATE_LIMIT_MS) {
    await failWith(ctx, job, 'pending', 'too_late', 'failed');
    return;
  }

  const attempts = job.attempts + 1;
  const content = await loadContent(ctx, job.content_item_id, job.platform);
  if (!content.ok) {
    if (content.reason === 'media_unavailable') {
      await retryLater(ctx, job, 'pending', { code: content.reason, message: PLATFORM_SEND_REASONS[content.reason], attempts });
    } else {
      await failWith(ctx, job, 'pending', content.reason, 'failed');
    }
    return;
  }

  let token: string;
  try {
    token = await accessToken(ctx, check.connectionId, job.platform);
  } catch (error) {
    if (error instanceof ReconnectNeededError) {
      await needsReconnect(ctx, job, 'pending', { connectionId: check.connectionId, detail: '', since: iso(nowMs(ctx)) });
      return;
    }
    logError(ctx, 'could not read an access token', error, { jobId: job.id });
    await retryLater(ctx, job, 'pending', {
      code: 'token_unavailable',
      message: PLATFORM_SEND_REASONS.token_unavailable,
      attempts,
    });
    return;
  }

  // The claim, immediately before the request. Zero rows: another run owns it.
  const claimedAt = iso(nowMs(ctx));
  const claimed = await transition(
    ctx,
    job,
    'pending',
    { state: 'sending', claimed_at: claimedAt, attempts },
    { unchangedSince: job.updated_at },
  );
  if (!claimed) return;

  // Deleted while it was being claimed: give the claim back before any request.
  // An unreadable post is not sent either.
  const after = await readItems(ctx, [job.content_item_id]);
  const post = after?.get(job.content_item_id);
  if (!post || post.deleted_at) {
    await transition(ctx, job, 'sending', { state: 'pending', claimed_at: null, attempts: job.attempts });
    return;
  }
  await audit(ctx, job, 'publish_attempt', { attempts });

  let result: SendResult;
  try {
    result = await sender.send({
      accountId: ctx.accountId,
      connectionId: check.connectionId,
      accessToken: token,
      platformAccountId: check.platformAccountId,
      refreshAccessToken: () => renewToken(ctx, check.connectionId, job.platform),
      body: content.body,
      mediaUrls: content.mediaUrls,
      options: content.options,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (error) {
    result = { status: 'uncertain', reason: error instanceof Error ? error.message : 'the sender stopped unexpectedly' };
  }

  switch (result.status) {
    case 'sent': {
      // The job first: once it says sent, nothing below can cause a second send.
      const done = await transition(ctx, job, 'sending', {
        state: 'sent',
        sent_at: iso(nowMs(ctx)),
        platform_post_id: result.postId,
        platform_post_url: result.postUrl ?? null,
        last_error: null,
        error_code: null,
        next_attempt_at: null,
      });
      if (!done) return;
      ctx.summary.sent += 1;
      await setContentStatus(ctx, job, 'posted');
      await audit(ctx, job, 'publish_success', { postId: result.postId });
      return;
    }
    case 'retry':
      await retryLater(ctx, job, 'sending', {
        code: 'retry',
        message: safeReason(result.reason, token),
        attempts,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    case 'uncertain':
      await markUncertain(ctx, job, safeReason(result.reason, token), claimedAt);
      return;
    case 'failed':
      await fail(ctx, job, 'sending', {
        code: result.code,
        message: safeReason(result.reason, token),
        alertKind: 'failed',
        since: claimedAt,
      });
      return;
    case 'reconnect':
      await needsReconnect(ctx, job, 'sending', {
        connectionId: check.connectionId,
        detail: safeReason(result.reason, token),
        since: claimedAt,
      });
      return;
  }
}

/**
 * One brand's sending step: stale claims, held jobs, then up to SEND_BATCH due
 * jobs, stopping before the deadline.
 */
export async function sendDuePlatformJobs(
  deps: PlatformSendDeps,
  brand: Pick<PlatformSendBrand, 'accountId'>,
  { deadline, summary = emptyPlatformSendSummary() }: { deadline: number; summary?: PlatformSendSummary },
): Promise<PlatformSendSummary> {
  const ctx: RunContext = {
    deps,
    accountId: brand.accountId,
    summary,
    deadline,
    stopped: new Set(),
    tokens: new Map(),
    publishing: null,
  };

  await sweepStaleClaims(ctx);
  await releaseHeld(ctx);

  for (const due of await findDue(ctx)) {
    if (nowMs(ctx) + SEND_TIMEOUT_MS + 2_000 > ctx.deadline) break;
    try {
      await sendOne(ctx, due);
    } catch (error) {
      logError(ctx, 'a send job could not be processed', error, { jobId: due.job.id });
    }
  }
  return ctx.summary;
}
