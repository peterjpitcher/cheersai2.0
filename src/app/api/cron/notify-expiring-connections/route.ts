import { NextResponse } from "next/server";

import { env } from "@/env";
import { sendEmail } from "@/lib/email/resend";
import { insertNotification } from "@/lib/notifications/insert";
import { isEmailEnabledForCategory } from "@/lib/notifications/routing";
import { tryCreateServiceSupabaseClient } from "@/lib/supabase/service";
import { verifyCronAuth } from "@/lib/security/cron-auth";
import { PLATFORM_LABELS } from '@/lib/platforms/registry';

export const dynamic = "force-dynamic";

// Warn when a connection expires within this many days (in-app notification)
const EXPIRY_WARNING_DAYS = 7;

// Email only when expiry is this close or less (NOTIF-04)
const EMAIL_THRESHOLD_DAYS = 4;

// DB row shapes returned by the queries below
type ExpiringConnectionRow = {
  id: string;
  account_id: string;
  provider: string;
  token_expires_at: string | null;
  expires_at: string | null;
};

type AccountRow = {
  email: string;
  display_name: string | null;
};

type PostingDefaultsRow = {
  notifications: Record<string, unknown> | null;
};

/**
 * Map provider identifiers to human-readable labels.
 */
function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    facebook: "Facebook Page",
    instagram: "Instagram Business",
    linkedin: PLATFORM_LABELS.linkedin,
    pinterest: PLATFORM_LABELS.pinterest,
  };
  return labels[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

/**
 * Compute the number of whole days until a connection expires.
 */
function daysUntilExpiry(expiresAt: string): number {
  return Math.ceil((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
}

async function notifyExpiringConnections(): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const service = tryCreateServiceSupabaseClient();
  if (!service) {
    return {
      status: 500,
      body: { error: "Supabase service role is not configured" },
    };
  }

  // Compute the expiry window: connections that expire between now and now + EXPIRY_WARNING_DAYS
  const now = new Date();
  const windowEnd = new Date(now.getTime() + EXPIRY_WARNING_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // Fetch connections expiring within the warning window (not already expired, not inactive).
  // Use token_expires_at (v2) with fallback to legacy expires_at.
  const { data: expiringConnections, error: connectionsError } = await service
    .from("social_connections")
    .select("id, account_id, provider, token_expires_at, expires_at")
    .neq("status", "inactive")
    .or("token_expires_at.not.is.null,expires_at.not.is.null")
    .returns<ExpiringConnectionRow[]>();

  if (connectionsError) {
    return {
      status: 500,
      body: { error: "Failed to query social_connections", message: connectionsError.message },
    };
  }

  if (!expiringConnections || expiringConnections.length === 0) {
    return {
      status: 200,
      body: { processed: 0, notified: 0, emailed: 0, skipped: 0, errors: 0 },
    };
  }

  // Filter in-memory using effective expiry (token_expires_at ?? expires_at)
  const nowMs = now.getTime();
  const windowEndMs = new Date(windowEnd).getTime();
  const connectionsInWindow = expiringConnections.filter((c) => {
    // Google access tokens expire every hour by design and are renewed from a
    // refresh token, so an expiry there is never something to warn about.
    if (c.provider === "gbp") return false;
    const effective = c.token_expires_at ?? c.expires_at;
    if (!effective) return false;
    const ms = new Date(effective).getTime();
    return ms > nowMs && ms < windowEndMs;
  });

  // LinkedIn and Pinterest are warned about only for a brand that has them
  // switched on: when an access token is running out with no usable refresh token
  // to renew it, or when the refresh token itself is running out. With no such
  // row this asks the database nothing more.
  const quiet = new Set<string>();
  // Connection id to the date its refresh token runs out, when that is near.
  const refreshEnding = new Map<string, string>();
  const appSent = expiringConnections.filter((c) => c.provider === "linkedin" || c.provider === "pinterest");
  for (const [platform, switchColumn] of [
    ["linkedin", "linkedin_enabled"],
    ["pinterest", "pinterest_enabled"],
  ] as const) {
    const rows = appSent.filter((c) => c.provider === platform);
    if (!rows.length) continue;
    const label = PLATFORM_LABELS[platform];
    const { data: tokens, error: tokensError } = await service
      .from("token_vault")
      .select("social_connection_id")
      .in("social_connection_id", rows.map((c) => c.id))
      .eq("token_type", "refresh");
    const { data: brands, error: brandsError } = await service
      .from("accounts")
      .select("id")
      .in("id", rows.map((c) => c.account_id))
      .eq(switchColumn, true);
    const { data: details, error: detailsError } = await service
      .from("social_connections")
      .select("id, metadata")
      .in("id", rows.map((c) => c.id));
    if (detailsError) {
      console.warn(`[notify-expiring-connections] ${label} metadata lookup failed:`, detailsError.message);
    }
    const refreshExpiry = new Map(
      ((details ?? []) as Array<{ id: string; metadata: { refreshTokenExpiresAt?: unknown } | null }>).map((row) => [
        row.id,
        typeof row.metadata?.refreshTokenExpiresAt === "string" ? row.metadata.refreshTokenExpiresAt : "",
      ]),
    );
    if (tokensError || brandsError) {
      // Warn rather than stay silent when either lookup fails.
      console.warn(`[notify-expiring-connections] ${label} lookups failed:`, (tokensError ?? brandsError)?.message);
      continue;
    }
    const renewable = new Set((tokens ?? []).map((row) => (row as { social_connection_id: string }).social_connection_id));
    const switchedOn = new Set((brands ?? []).map((row) => (row as { id: string }).id));
    for (const c of rows) {
      if (!switchedOn.has(c.account_id)) {
        quiet.add(c.id);
        continue;
      }
      const expiry = refreshExpiry.get(c.id) ?? "";
      // NaN (nothing stored, or unreadable) fails both comparisons.
      const ms = Date.parse(expiry);
      if (ms > nowMs && ms < windowEndMs) refreshEnding.set(c.id, expiry);
      else if (renewable.has(c.id) && !(ms <= nowMs)) quiet.add(c.id);
    }
  }
  const toWarn = [
    ...connectionsInWindow,
    ...appSent.filter((c) => refreshEnding.has(c.id) && !connectionsInWindow.includes(c)),
  ].filter((c) => !quiet.has(c.id));

  let notified = 0;
  let emailed = 0;
  let skipped = 0;
  let errors = 0;

  for (const connection of toWarn) {
    try {
      // Prefer token_expires_at (v2); fall back to legacy expires_at
      const effectiveExpiry =
        refreshEnding.get(connection.id) ?? (connection.token_expires_at ?? connection.expires_at)!;
      const days = daysUntilExpiry(effectiveExpiry);
      const label = providerLabel(connection.provider);
      const dayWord = days === 1 ? "day" : "days";

      // ── Insert in-app notification via shared helper (idempotency built in) ──
      const notification = await insertNotification({
        supabase: service,
        accountId: connection.account_id,
        category: "connection_expiring",
        title: `${label} token expires in ${days} ${dayWord}`,
        body: `Your ${label} connection expires in ${days} ${dayWord}. Reconnect to avoid publishing failures.`,
        resourceType: "connection",
        resourceId: connection.id,
      });

      if (notification.status === "failed") {
        // Nothing was recorded, so this is a failure, not "already notified".
        // Report it, and still send the email below so the owner hears.
        errors++;
        console.error(
          `[notify-expiring-connections] Failed to record notification for connection ${connection.id}:`,
          notification.error,
        );
      } else if (notification.status === "duplicate") {
        // Already notified within 24h — skip
        skipped++;
        continue;
      } else {
        notified++;
      }

      // ── Email only when <= 4 days (NOTIF-04) ─────────────────────────────
      if (days > EMAIL_THRESHOLD_DAYS) {
        continue;
      }

      // Check account notification preferences
      const { data: postingDefaults, error: pdError } = await service
        .from("posting_defaults")
        .select("notifications")
        .eq("account_id", connection.account_id)
        .maybeSingle<PostingDefaultsRow>();

      if (pdError) {
        console.warn(
          `[notify-expiring-connections] Could not read posting_defaults for account ${connection.account_id}:`,
          pdError.message,
        );
        continue;
      }

      if (!isEmailEnabledForCategory("connection_expiring", postingDefaults?.notifications)) {
        continue;
      }

      // Fetch account email
      const { data: account, error: accountError } = await service
        .from("accounts")
        .select("email, display_name")
        .eq("id", connection.account_id)
        .single<AccountRow>();

      if (accountError || !account?.email) {
        console.warn(
          `[notify-expiring-connections] Could not find email for account ${connection.account_id}:`,
          accountError?.message,
        );
        continue;
      }

      // Build and send the email
      const connectionsUrl = `${env.client.NEXT_PUBLIC_SITE_URL}/connections`;
      const greeting = account.display_name ? `Hi ${account.display_name},` : "Hi,";

      const html = `
<p>${greeting}</p>
<p>Your <strong>${label}</strong> connection expires in <strong>${days} ${dayWord}</strong>. Please reconnect now to avoid publishing failures.</p>
<p>
  <a href="${connectionsUrl}">Reconnect your ${label} account</a>
</p>
<p>If you don't reconnect before the token expires, scheduled posts to ${label} will fail.</p>
<p>— Cheers by Orange Jelly</p>
`.trim();

      await sendEmail({
        to: account.email,
        subject: `[Cheers] ${label} token expires in ${days} ${dayWord}`,
        html,
      });

      emailed++;
    } catch (err) {
      // Isolate per-connection errors so one failure doesn't abort the rest
      console.error(
        `[notify-expiring-connections] Unexpected error processing connection ${connection.id}:`,
        err instanceof Error ? err.message : String(err),
      );
      errors++;
    }
  }

  // Any error fails the run so it shows up in Vercel instead of passing quietly.
  return {
    status: errors > 0 ? 500 : 200,
    body: {
      processed: toWarn.length,
      notified,
      emailed,
      skipped,
      errors,
    },
  };
}

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const result = await notifyExpiringConnections();
  return NextResponse.json(result.body, { status: result.status });
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
