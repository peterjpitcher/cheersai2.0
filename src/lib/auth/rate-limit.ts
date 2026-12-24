import 'server-only';

import crypto from 'node:crypto';
import net from 'node:net';

import { env } from '@/env';
import { AI_DAILY_GENERATIONS_PER_BRAND } from '@/lib/ai/limits';
import { reportAuthFailure } from '@/lib/auth/alerts';
import { clientIp } from '@/lib/client-ip';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

// ---------------------------------------------------------------------------
// Auth rate limits, kept in our own database (tasks/SPEC-self-serve-signup.md
// §4.11, decision P8). Every attempt is counted by public.consume_rate_limit
// (migration 20260928120000) through the service-role client.
//
// Fails closed: if the limiter cannot answer, the caller refuses the action with
// a visible error and the operator is told. The migration must therefore be
// applied before this code deploys.
// ---------------------------------------------------------------------------

export type AuthRateLimitAction =
  | 'password_sign_in'
  | 'magic_link'
  | 'password_reset'
  | 'signup_request'
  | 'signup_email_site'
  | 'signup_widget_report'
  | 'signup_venue'
  | 'ai_post_generation'
  | 'owner_data_export'
  | 'owner_data_export_lock'
  | 'owner_data_export_attempt'
  | 'venue_closure_lock'
  | 'venue_closure_attempt'
  | 'tournament_feed'
  | 'booking_key_failure'
  | 'link_in_bio_tracking'
  | 'link_in_bio_picture'
  | 'team_invite_resend'
  | 'billing_action'
  | 'password_change';

type LimitScope = 'email_ip' | 'email' | 'ip' | 'site' | 'user' | 'account';

/**
 * Who an attempt is counted against. userId is the verified session's login id
 * (never a form value); only the 'user' scope uses it. accountId is the
 * signed-in owner's active brand (never a form value); only the 'account'
 * scope uses it.
 */
export interface RateLimitSubject {
  email: string;
  ip: string;
  userId?: string;
  accountId?: string;
}

interface LimitRule {
  scope: LimitScope;
  limit: number;
  windowSeconds: number;
}

/**
 * Spec §4.11. Password sign-in is keyed on the email and IP pair, so nobody can
 * lock a venue out of its login by failing to sign in as it from somewhere
 * else. Magic links and resets are keyed on the email alone as well, because
 * each one sends an email to that address.
 */
export const AUTH_RATE_LIMIT_RULES: Record<AuthRateLimitAction, readonly LimitRule[]> = {
  password_sign_in: [
    { scope: 'email_ip', limit: 5, windowSeconds: 60 },
    { scope: 'ip', limit: 20, windowSeconds: 60 },
  ],
  magic_link: [
    { scope: 'email', limit: 3, windowSeconds: 60 * 60 },
    { scope: 'ip', limit: 10, windowSeconds: 60 * 60 },
  ],
  password_reset: [
    { scope: 'email', limit: 3, windowSeconds: 60 * 60 },
    { scope: 'ip', limit: 10, windowSeconds: 60 * 60 },
  ],
  // Self-serve sign-up requests (spec §4.2 step 4): each one can send an email.
  signup_request: [
    { scope: 'email', limit: 3, windowSeconds: 60 * 60 },
    { scope: 'ip', limit: 10, windowSeconds: 60 * 60 },
  ],
  // Every sign-up email the site sends, whoever asked for it: a ceiling that
  // protects the shared Resend sender (auth.orangejelly.co.uk). Counted only
  // after a request has passed the per-email and per-IP limits.
  signup_email_site: [{ scope: 'site', limit: 60, windowSeconds: 60 * 60 }],
  // Browser reports that the Turnstile widget failed: a few per IP, so the
  // report cannot be used to flood operator alerts.
  signup_widget_report: [{ scope: 'ip', limit: 3, windowSeconds: 60 * 60 }],
  // Venue creation at /signup/venue (spec §4.4): 10 an hour per signed-in login.
  signup_venue: [{ scope: 'user', limit: 10, windowSeconds: 60 * 60 }],
  // AI writing from the create wizard, per brand: a ceiling on spend.
  ai_post_generation: [{ scope: 'account', limit: AI_DAILY_GENERATIONS_PER_BRAND, windowSeconds: 24 * 60 * 60 }],
  // An owner's "Download my data" in Settings (spec section 5, "Later (P10)"):
  // 3 per brand per 24-hour window, whoever in the brand asks. Each one reads
  // every post and signs every media link, so the cap keeps one brand from
  // loading the database. Checked with peekAuthRateLimit before the export is
  // built and counted only once the file is ready to send.
  owner_data_export: [{ scope: 'account', limit: 3, windowSeconds: 24 * 60 * 60 }],
  // A per-brand claim held while one export is built (60 seconds, the route's
  // maxDuration), so a burst of presses builds one export, not one each...
  owner_data_export_lock: [{ scope: 'account', limit: 1, windowSeconds: 60 }],
  // ...and at most 10 builds per brand per 24-hour window, counted when the
  // claim is taken, so exports that keep failing or being cut off by the time
  // limit (and so are never counted as downloads) cannot run on without end.
  owner_data_export_attempt: [{ scope: 'account', limit: 10, windowSeconds: 24 * 60 * 60 }],
  // "Ask us to close this venue": a per-brand claim held for 60 seconds, so
  // two tabs or two owners pressing Send together send one request...
  venue_closure_lock: [{ scope: 'account', limit: 1, windowSeconds: 60 }],
  // ...and at most 5 sends per brand per 24-hour window, so a request that
  // keeps failing to be recorded cannot flood the operator's inbox.
  venue_closure_attempt: [{ scope: 'account', limit: 5, windowSeconds: 24 * 60 * 60 }],
  // The tournament feed, per address. A venue website calls it server side, so
  // all its visitors share a few addresses: the ceiling is deliberately high.
  tournament_feed: [{ scope: 'ip', limit: 600, windowSeconds: 60 }],
  // Wrong keys sent to /api/booking-conversions. Accepted bookings never count.
  booking_key_failure: [{ scope: 'ip', limit: 20, windowSeconds: 60 }],
  // Public link-in-bio taps and page views counted from one address. A visitor
  // over the limit, or a limiter that cannot answer, only means no count.
  link_in_bio_tracking: [{ scope: 'ip', limit: 60, windowSeconds: 60 }],
  // Public page pictures made from scratch (cached copies never count). Set
  // high: many phones can share one mobile address.
  link_in_bio_picture: [{ scope: 'ip', limit: 600, windowSeconds: 60 }],
  // "Send again" for an invite never taken up: each one sends an email.
  team_invite_resend: [
    { scope: 'email', limit: 3, windowSeconds: 60 * 60 },
    { scope: 'account', limit: 20, windowSeconds: 24 * 60 * 60 },
  ],
  // Checkout, the billing portal and Check again, per brand: each calls Stripe.
  billing_action: [{ scope: 'account', limit: 30, windowSeconds: 10 * 60 }],
  // Changing a password from Settings checks the current one, so it is limited
  // per login like sign-in.
  password_change: [{ scope: 'user', limit: 5, windowSeconds: 15 * 60 }],
};

export type AuthRateLimitDecision =
  | { status: 'allowed' }
  | { status: 'limited'; retryAfterSeconds: number }
  | { status: 'unavailable' };

// ---------------------------------------------------------------------------
// Keys
//
// The HMAC key is derived from TOKEN_VAULT_KEY with HKDF-SHA256 and a fixed
// label, so there is no new environment variable to set in Vercel.
// Why TOKEN_VAULT_KEY: it is 32 random bytes, server-only, and already required
// (and checked as 64 hex characters) by src/env.ts in every production-mode
// build, Production and Preview alike. It is not stored in the database, so
// someone who can read auth_rate_limits still cannot test email or IP guesses
// against the keys. (The service role key would not give that: it opens the
// database itself.) HKDF with its own label keeps the two uses apart: the
// derived key reveals nothing about the vault key. Rotating TOKEN_VAULT_KEY
// only restarts the counters, which is harmless.
// ---------------------------------------------------------------------------

const HMAC_KEY_LABEL = 'cheersai/auth-rate-limit/hmac-sha256/v1';
const HEX_KEY_PATTERN = /^[0-9a-f]{64}$/i;

let cachedHmacKey: { source: string; key: Buffer } | null = null;

function rateLimitHmacKey(): Buffer {
  const source = env.server.TOKEN_VAULT_KEY;
  if (!source || !HEX_KEY_PATTERN.test(source)) {
    throw new Error('TOKEN_VAULT_KEY is missing or not 64 hex characters, so rate-limit keys cannot be made.');
  }
  if (cachedHmacKey?.source === source) return cachedHmacKey.key;
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(source, 'hex'), Buffer.alloc(0), HMAC_KEY_LABEL, 32));
  cachedHmacKey = { source, key };
  return key;
}

/** The stored key: purpose and scope in clear, the email, IP, login id and brand id only as an HMAC. */
export function rateLimitKey(
  hmacKey: Buffer,
  action: AuthRateLimitAction,
  scope: LimitScope,
  subject: RateLimitSubject,
): string {
  if (scope === 'user' && !subject.userId) {
    throw new Error(`The ${action} rate limit is per login, but no login id was given.`);
  }
  if (scope === 'account' && !subject.accountId) {
    throw new Error(`The ${action} rate limit is per brand, but no brand id was given.`);
  }
  const input =
    scope === 'email_ip'
      ? `email_ip\n${subject.email}\n${subject.ip}`
      : scope === 'email'
        ? `email\n${subject.email}`
        : scope === 'ip'
          ? `ip\n${subject.ip}`
          : scope === 'user'
            ? `user\n${subject.userId}`
            : scope === 'account'
              ? `account\n${subject.accountId}`
              : 'site';
  const digest = crypto.createHmac('sha256', hmacKey).update(input).digest('hex');
  return `${action}:${scope}:${digest}`;
}

// ---------------------------------------------------------------------------
// Client IP
// ---------------------------------------------------------------------------

/**
 * The visitor's IP from `clientIp()` (src/lib/client-ip.ts): the address Vercel
 * saw, which it sets and overwrites so a client cannot choose it, or
 * cf-connecting-ip when that address is a Cloudflare edge. `unknown` when there
 * is none (never on Vercel).
 */
export function clientIpFromHeaders(headers: Pick<Headers, 'get'>): string {
  return normaliseIp(clientIp(headers) ?? '');
}

/**
 * IPv4 as is. IPv6 counts per /64, because one home or server usually holds a
 * whole /64 and could otherwise pick a fresh address for every attempt.
 * Anything unparseable is used as given.
 */
export function normaliseIp(raw: string): string {
  const ip = raw.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1').split('%')[0] ?? '';
  if (!ip) return 'unknown';
  if (net.isIPv4(ip)) return ip;
  if (!net.isIPv6(ip)) return ip;

  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped?.[1] && net.isIPv4(mapped[1])) return mapped[1];

  const groups = expandIpv6(ip);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : ip;
}

function expandIpv6(ip: string): string[] | null {
  let address = ip;
  const embedded = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (embedded?.[1]) {
    const [a, b, c, d] = embedded[1].split('.').map(Number) as [number, number, number, number];
    address = `${address.slice(0, -embedded[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => group.replace(/^0+(?=.)/, ''));
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

interface ConsumeRow {
  allowed: boolean;
  resetsAt: string;
}

function parseConsumeRow(data: unknown): ConsumeRow | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const { allowed, resets_at: resetsAt } = row as { allowed?: unknown; resets_at?: unknown };
  if (typeof allowed !== 'boolean' || typeof resetsAt !== 'string') return null;
  return { allowed, resetsAt };
}

export type AuthRateLimitAnswer = Exclude<AuthRateLimitDecision, { status: 'unavailable' }>;

/**
 * Count one attempt at an auth action and say whether it may go ahead.
 * Every rule for the action is counted, and all must allow it. Throws on any
 * error (no key, no database, no function, a malformed answer): the caller
 * must refuse the action and report the failure. The sign-up request uses this
 * directly so that it reports through its own operator alert.
 */
export async function consumeAuthRateLimit(
  action: AuthRateLimitAction,
  subject: RateLimitSubject,
): Promise<AuthRateLimitAnswer> {
  const rules = AUTH_RATE_LIMIT_RULES[action];
  const hmacKey = rateLimitHmacKey();
  const service = createServiceSupabaseClient();
  const results = await Promise.all(
    rules.map(async (rule) => {
      const { data, error } = await service.rpc('consume_rate_limit', {
        p_key: rateLimitKey(hmacKey, action, rule.scope, subject),
        p_limit: rule.limit,
        p_window_seconds: rule.windowSeconds,
      });
      if (error) throw new Error(`consume_rate_limit failed: ${error.message}`);
      const row = parseConsumeRow(data);
      if (!row) throw new Error('consume_rate_limit returned no usable row');
      return { rule, row };
    }),
  );

  const blocked = results.filter(({ row }) => !row.allowed);
  if (blocked.length === 0) return { status: 'allowed' };

  const now = Date.now();
  const waits = blocked.map(({ rule, row }) => {
    const seconds = Math.ceil((Date.parse(row.resetsAt) - now) / 1000);
    return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 1), rule.windowSeconds) : rule.windowSeconds;
  });
  return { status: 'limited', retryAfterSeconds: Math.max(...waits) };
}

/**
 * Whether consumeAuthRateLimit would refuse right now, without counting
 * anything: a plain read of the counters. The sign-up uses it for the
 * site-wide email ceiling, which it checks before creating anything and
 * counts only once the address is known to be one Supabase accepts. Throws on
 * any error, like consumeAuthRateLimit.
 */
export async function peekAuthRateLimit(
  action: AuthRateLimitAction,
  subject: RateLimitSubject,
): Promise<AuthRateLimitAnswer> {
  const rules = AUTH_RATE_LIMIT_RULES[action];
  const hmacKey = rateLimitHmacKey();
  const service = createServiceSupabaseClient();
  const keys = rules.map((rule) => rateLimitKey(hmacKey, action, rule.scope, subject));
  const { data, error } = await service.from('auth_rate_limits').select('key, count, reset_at').in('key', keys);
  if (error) throw new Error(`auth_rate_limits read failed: ${error.message}`);

  const now = Date.now();
  const rows = (data ?? []) as Array<{ key: string; count: number; reset_at: string }>;
  const waits = rules.flatMap((rule, index) => {
    const row = rows.find((candidate) => candidate.key === keys[index]);
    const resetsAt = row ? Date.parse(row.reset_at) : Number.NaN;
    if (!row || !Number.isFinite(resetsAt) || resetsAt <= now || row.count < rule.limit) return [];
    return [Math.min(Math.max(Math.ceil((resetsAt - now) / 1000), 1), rule.windowSeconds)];
  });
  return waits.length === 0 ? { status: 'allowed' } : { status: 'limited', retryAfterSeconds: Math.max(...waits) };
}

/**
 * consumeAuthRateLimit for sign-in, magic links and resets: any error returns
 * `unavailable` after telling the operator; callers must then refuse.
 */
export async function checkAuthRateLimit(
  action: AuthRateLimitAction,
  subject: RateLimitSubject,
): Promise<AuthRateLimitDecision> {
  try {
    return await consumeAuthRateLimit(action, subject);
  } catch (error) {
    await reportAuthFailure('rate_limiter', error);
    return { status: 'unavailable' };
  }
}

// ---------------------------------------------------------------------------
// In-memory helpers for two non-auth API routes (the tournament feed and the
// event-artwork import). Per server instance only; not used for sign-in.
// ---------------------------------------------------------------------------

function hashValue(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function getRateLimitKey(request: Request, prefix: string): string {
  const ip = clientIp(request.headers);
  const base = ip
    ? `ip:${ip}`
    : `ua:${hashValue(request.headers.get('user-agent') ?? 'unknown')}`;
  return `${prefix}:${base}`;
}

const fallbackStore = new Map<string, { count: number; resetAt: number }>();

export async function isRateLimited(params: {
  key: string;
  maxAttempts: number;
  windowMs: number;
}): Promise<boolean> {
  const { key, maxAttempts, windowMs } = params;
  const now = Date.now();
  const record = fallbackStore.get(key);

  if (!record || record.resetAt < now) {
    fallbackStore.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }

  record.count += 1;
  fallbackStore.set(key, record);
  return record.count > maxAttempts;
}
