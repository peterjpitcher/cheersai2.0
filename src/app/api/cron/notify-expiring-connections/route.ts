import { NextResponse } from "next/server";

import { insertNotification } from "@/lib/notifications/insert";
import { AD_ACCOUNT_RESOURCE, EXPIRING_CATEGORY } from "@/lib/notifications/expiry-alerts";
import { tryCreateServiceSupabaseClient } from "@/lib/supabase/service";
import { verifyCronAuth } from "@/lib/security/cron-auth";
import { PLATFORM_LABELS } from '@/lib/platforms/registry';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('notify-expiring-connections');

export const dynamic = "force-dynamic";

// Warn when a connection expires within this many days (in-app notification)
const EXPIRY_WARNING_DAYS = 7;

// DB row shapes returned by the queries below
type ExpiringConnectionRow = {
  id: string;
  account_id: string;
  provider: string;
  token_expires_at: string | null;
  expires_at: string | null;
};

type ExpiringAdRow = { id: string; account_id: string; token_expires_at: string | null };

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

  // Meta Ads sign-ins running out, for brands with paid ads switched on.
  const { data: adRows, error: adError } = await service
    .from("meta_ad_accounts")
    .select("id, account_id, token_expires_at")
    .gt("token_expires_at", now.toISOString())
    .lt("token_expires_at", windowEnd)
    .returns<ExpiringAdRow[]>();
  let adFailures = 0;
  let expiringAds: ExpiringAdRow[] = adRows ?? [];
  if (adError) {
    adFailures = 1;
    logger.error("Meta Ads expiry dates could not be read", toLoggableError(adError));
  }
  if (expiringAds.length) {
    const { data: brands, error: brandsError } = await service
      .from("accounts")
      .select("id")
      .in("id", expiringAds.map((ad) => ad.account_id))
      .eq("paid_ads_enabled", true);
    // Warn rather than stay silent when the switch cannot be read.
    if (brandsError) {
      logger.warn("paid ads switch lookup failed", { detail: brandsError.message });
    } else {
      const switchedOn = new Set((brands ?? []).map((row) => (row as { id: string }).id));
      expiringAds = expiringAds.filter((ad) => switchedOn.has(ad.account_id));
    }
  }

  // Filter in-memory using effective expiry (token_expires_at ?? expires_at)
  const nowMs = now.getTime();
  const windowEndMs = new Date(windowEnd).getTime();
  const connectionsInWindow = (expiringConnections ?? []).filter((c) => {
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
  const appSent = (expiringConnections ?? []).filter((c) => c.provider === "linkedin" || c.provider === "pinterest");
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
      logger.warn(`${label} metadata lookup failed`, { detail: detailsError.message });
    }
    const refreshExpiry = new Map(
      ((details ?? []) as Array<{ id: string; metadata: { refreshTokenExpiresAt?: unknown } | null }>).map((row) => [
        row.id,
        typeof row.metadata?.refreshTokenExpiresAt === "string" ? row.metadata.refreshTokenExpiresAt : "",
      ]),
    );
    if (tokensError || brandsError) {
      // Warn rather than stay silent when either lookup fails.
      logger.warn(`${label} lookups failed`, { detail: (tokensError ?? brandsError)?.message });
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

  const warnings = [
    ...toWarn.map((connection) => {
      const label = providerLabel(connection.provider);
      return {
        id: connection.id,
        accountId: connection.account_id,
        resourceType: "connection",
        label,
        expiresAt: refreshEnding.get(connection.id) ?? (connection.token_expires_at ?? connection.expires_at)!,
        consequence: "posts to it will fail",
      };
    }),
    ...expiringAds.map((ad) => ({
      id: ad.id,
      accountId: ad.account_id,
      resourceType: AD_ACCOUNT_RESOURCE,
      label: "Meta Ads",
      expiresAt: ad.token_expires_at!,
      consequence: "your campaigns stop being managed",
    })),
  ];

  let notified = 0;
  let skipped = 0;
  let errors = adFailures;

  for (const warning of warnings) {
    try {
      const days = daysUntilExpiry(warning.expiresAt);
      const dayWord = days === 1 ? "day" : "days";

      // The in-app notice. The email goes with the other owner emails
      // (src/lib/notifications/tell-owners.ts), one per brand.
      const notification = await insertNotification({
        supabase: service,
        accountId: warning.accountId,
        category: EXPIRING_CATEGORY,
        title: `${warning.label}: reconnect within ${days} ${dayWord}`,
        body: `Your ${warning.label} connection runs out in ${days} ${dayWord}. Reconnect it, or ${warning.consequence}.`,
        resourceType: warning.resourceType,
        resourceId: warning.id,
      });

      if (notification.status === "failed") {
        // Nothing was recorded, so this is a failure, not "already notified".
        errors++;
        logger.error(`Failed to record notification for connection ${warning.id}`, toLoggableError(notification.error));
      } else if (notification.status === "duplicate") {
        skipped++;
      } else {
        notified++;
      }
    } catch (err) {
      // Isolate per-connection errors so one failure doesn't abort the rest
      logger.error(`Unexpected error processing connection ${warning.id}`, toLoggableError(err instanceof Error ? err.message : String(err)));
      errors++;
    }
  }

  // Any error fails the run so it shows up in Vercel instead of passing quietly.
  return {
    status: errors > 0 ? 500 : 200,
    body: {
      processed: warnings.length,
      notified,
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
