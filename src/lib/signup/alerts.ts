import 'server-only';

import { env } from '@/env';
import { logAdminEvent } from '@/lib/admin/audit';
import { sendEmail } from '@/lib/email/resend';
import { createLogger } from '@/lib/logging';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { toLoggableError } from '@/lib/logging/to-error';

// ---------------------------------------------------------------------------
// Operator alerts for self-serve sign-up (tasks/SPEC-self-serve-signup.md
// §4.9): the sign-up request (/signup), venue creation (/signup/venue), the
// nightly login clean-up, and the owner's Settings actions that came with it
// (section 5, "Later (P10)": "Download my data" and "Ask us to close this
// venue"); also the switch itself, when it is on while billing enforcement is
// off (./switch.ts keeps sign-up closed then). Sign-up is a public write path,
// so every failure caused by a dependency is refused with a visible error AND
// made visible on our side.
//
// For each failure:
//   1. log it (Vercel logs);
//   2. count it in the database limiter under 'signup_alert:kind:<kind>'
//      (one atomic call that also says whether this is the first of the hour);
//   3. write an 'operator_signup_alert' row to admin_audit (kind and count
//      only; kept 6 years), so an outage that also stopped the email is still
//      on record;
//   4. email the operator, at most once per kind per hour.
// If the database is down (steps 2 and 3 fail), the email goes anyway, at most
// once per kind per server instance per hour.
//
// Never throws, and never records or sends the visitor's email or IP address.
// ---------------------------------------------------------------------------

export type SignupFailureKind =
  | 'switch'
  | 'signup_without_enforcement'
  | 'turnstile'
  | 'turnstile_widget'
  | 'rate_limiter'
  | 'site_limit'
  | 'lookup'
  | 'generate_link'
  | 'database'
  | 'email'
  | 'login_cleanup'
  | 'session'
  | 'venue_lookup'
  | 'account_update'
  | 'provisioning'
  | 'venue_notice'
  | 'owner_export'
  | 'closure_request'
  | 'closure_notice'
  | 'admin_export'
  | 'unexpected';

const WHAT_BROKE: Record<SignupFailureKind, string> = {
  switch: 'Cheers could not read the self-serve sign-up switch (app_flags.self_serve_signup), so sign-up is refused as if it were off.',
  signup_without_enforcement:
    'The self-serve sign-up switch (app_flags.self_serve_signup) is on, but billing enforcement (app_flags.billing_enforcement) is off or missing, so Cheers keeps sign-up closed: without enforcement, a venue that skipped Checkout would use Cheers free (spec decision P3). Either turn billing_enforcement on (after re-checking billing_override on every live brand) or turn self_serve_signup off. The opening-day order is billing_enforcement first, then self_serve_signup.',
  turnstile:
    'Cheers could not check the Cloudflare Turnstile answer on the sign-up form (TURNSTILE_SECRET_KEY missing or rejected, Cloudflare down or slow, or test keys in Production).',
  turnstile_widget:
    "A visitor's browser reported that the Cloudflare Turnstile check on the sign-up form could not load or was refused by Cloudflare as misconfigured (the script blocked or down, or a site key or domain error code), so they could not ask to sign up. They were shown an error and our email address. Visitor-side failures (timeouts, failed challenges) are not reported.",
  rate_limiter: 'Cheers could not check the sign-up rate limits (public.consume_rate_limit failed; Supabase may be down).',
  site_limit:
    'The site-wide limit of 60 sign-up emails an hour was reached, so further sign-up requests are refused this hour. It protects the shared sending address; check for abuse before raising it.',
  lookup:
    'Cheers could not read the brands of a login asking to sign up (reading account_members, team_invitations or accounts failed), so it could not tell a team member from a new venue.',
  generate_link: 'Supabase Auth could not create a sign-up or invite link (auth.admin.generateLink failed).',
  database: 'Cheers could not record a sign-up request in public.self_serve_signups (record_self_serve_signup_request failed).',
  email: 'Resend could not send a sign-up email (confirmation, member invite or "you already have a login").',
  login_cleanup:
    'The daily data-retention run could not delete some self-serve logins that never became a venue (public.delete_stale_self_serve_login answered failed or errored; a login with rows in audit_log cannot be deleted). The other retention rules ran. The next daily run tries again; the Vercel logs name each user id and the reason.',
  session:
    'Cheers could not read the signed-in login on the venue set-up page (/signup/venue) (Supabase Auth getUser failed for a reason other than being signed out), so the person could not create their venue.',
  venue_lookup:
    "Cheers could not read a signed-in login's sign-up record or brands on the venue set-up page (reading self_serve_signups or account_members, or recording when the email was confirmed, failed), so it could not tell whether they may create a venue.",
  account_update:
    "Supabase Auth could not save a new owner's password and name on the venue set-up page (auth.updateUser failed), so their venue was not created.",
  provisioning:
    'Cheers could not create a self-serve venue (public.provision_self_serve_brand failed or gave an answer the app does not expect). Nothing was created: the function undoes its own writes.',
  venue_notice:
    'A self-serve venue was created, but its new-venue email to you or its admin_audit record (self_serve_venue_created) could not be written. The customer carried on to Billing; the Vercel logs have the venue id.',
  owner_export:
    "An owner's \"Download my data\" in Settings failed (the sign-in or owner lookup, the export limiter, reading the brand's posts, profile, link-in-bio or media, signing the media links, or recording the export in admin_audit), or the brand has started 10 exports in a 24-hour window without finishing its downloads (exports failing or cut off by the time limit). Nothing was downloaded; the owner was shown an error and our email address, so they may email you for a copy (Admin, Offboarding, Export data). The Vercel logs have the brand id.",
  closure_request:
    'An owner pressed "Ask us to close this venue" in Settings, but Cheers could not check for an earlier request (admin_audit lookup), or OPERATOR_ALERT_EMAIL is not set, or the request email to you could not be sent. Nothing was closed or deleted; the owner was told it failed and asked to try again or email us. The Vercel logs have the brand id.',
  closure_notice:
    "An owner's request from Settings to close their venue was emailed to you, but its admin_audit record (venue_closure_request) could not be written or the owner's confirmation email could not be sent. The owner was told we have the request. The Vercel logs have the brand id.",
  admin_export:
    'Admin, Offboarding, Export data failed because Cheers could not look up the signed-in login (a membership, admin or brand lookup failed; Supabase may be down). Nothing was downloaded and the page said the export failed. No customer is affected.',
  unexpected: 'Something unexpected failed while handling a sign-up request (for example the service-role client could not be created). The error below says what.',
};

/** The owner's Settings actions: same bookkeeping and digest as sign-up, their own subject line. */
const OWNER_REQUEST_KINDS: ReadonlySet<SignupFailureKind> = new Set(['owner_export', 'closure_request', 'closure_notice']);

function subjectFor(kind: SignupFailureKind): string {
  if (OWNER_REQUEST_KINDS.has(kind)) return 'Owner request problem';
  if (kind === 'admin_export') return 'Admin export problem';
  return 'Sign-up problem';
}

function whoWasTold(kind: SignupFailureKind): string {
  if (OWNER_REQUEST_KINDS.has(kind)) return 'The owner is told what happened and given our email address.';
  if (kind === 'admin_export') return 'The Admin page said the export failed.';
  if (kind === 'signup_without_enforcement') {
    return 'Visitors are treated exactly as when the switch is off: the home page goes to the login page and /signup says sign-up is not open yet. Nobody is shown an error.';
  }
  return 'Visitors are shown an error and asked to try again or email us.';
}

const ALERT_WINDOW_SECONDS = 60 * 60;
const ALERT_TIMEOUT_MS = 3000;
/** Bookkeeping rows per kind per hour; the count on the last one says how many more there were. */
const MAX_AUDIT_ROWS_PER_HOUR = 50;

const logger = createLogger('signup');
const lastEmailAt = new Map<SignupFailureKind, number>();

/** Test hook: forget which alerts this server instance has already sent. */
export function resetSignupAlertsForTests(): void {
  lastEmailAt.clear();
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Keeps any email address that a dependency echoed back out of logs and alerts. */
export function redactEmails(text: string): string {
  return text.replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[email]');
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Steps 2 and 3. Returns whether to email, or null when the database could not be used. */
async function recordInDatabase(kind: SignupFailureKind): Promise<boolean | null> {
  try {
    const service = createServiceSupabaseClient();
    const { data, error } = await withTimeout(
      Promise.resolve(
        service.rpc('consume_rate_limit', {
          p_key: `signup_alert:kind:${kind}`,
          p_limit: 1,
          p_window_seconds: ALERT_WINDOW_SECONDS,
        }),
      ),
      ALERT_TIMEOUT_MS,
    );
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as { allowed?: unknown; hits?: unknown } | null;
    if (!row || typeof row.allowed !== 'boolean' || typeof row.hits !== 'number') {
      throw new Error('consume_rate_limit returned no usable row');
    }
    if (row.hits <= MAX_AUDIT_ROWS_PER_HOUR) {
      try {
        await withTimeout(
          logAdminEvent({
            actorUserId: null,
            action: 'operator_signup_alert',
            detail: { kind, count: row.hits },
            result: 'failure',
          }),
          ALERT_TIMEOUT_MS,
        );
      } catch (auditError) {
        logger.error('could not record the sign-up alert in admin_audit', auditError instanceof Error ? auditError : undefined, {
          kind,
        });
      }
    }
    return row.allowed;
  } catch (bookkeepingError) {
    logger.error('could not count the sign-up alert in the database', bookkeepingError instanceof Error ? bookkeepingError : undefined, {
      kind,
    });
    return null;
  }
}

export async function reportSignupFailure(kind: SignupFailureKind, error: unknown): Promise<void> {
  const message = redactEmails(error instanceof Error ? error.message : String(error));
  logger.error(`sign-up ${kind} failed`, undefined, { kind, message });

  let shouldEmail = await recordInDatabase(kind);
  if (shouldEmail === null) {
    const now = Date.now();
    const last = lastEmailAt.get(kind);
    shouldEmail = last === undefined || now - last >= ALERT_WINDOW_SECONDS * 1000;
  }
  if (!shouldEmail) return;
  lastEmailAt.set(kind, Date.now());

  const to = env.server.OPERATOR_ALERT_EMAIL;
  if (!to) {
    logger.error('OPERATOR_ALERT_EMAIL is not set; the sign-up failure alert was not sent.');
    return;
  }

  try {
    await withTimeout(
      sendEmail({
        to,
        subject: `[Cheers operator] ${subjectFor(kind)}: ${kind}`,
        html: `
<p>${escapeHtml(WHAT_BROKE[kind])}</p>
<p>Error: ${escapeHtml(message.slice(0, 500))}</p>
<p>${whoWasTold(kind)} You will not get another email about this kind of problem for an hour; the Vercel logs have every failure, and admin_audit has an operator_signup_alert row for each (up to ${MAX_AUDIT_ROWS_PER_HOUR} an hour).</p>
`.trim(),
        required: true,
      }),
      ALERT_TIMEOUT_MS,
    );
  } catch (alertError) {
    logger.error('could not send the sign-up failure alert', toLoggableError(alertError instanceof Error ? alertError.message : alertError));
  }
}
