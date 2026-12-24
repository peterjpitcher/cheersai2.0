import { requireAuthContext } from "@/lib/auth/server";
import { googleProblem, type GoogleProblemRow } from "@/lib/google-posts/failed";
import { isSchemaMissingError } from "@/lib/supabase/errors";
import { readAll, readChunked, type Read } from "@/lib/supabase/paged";
import { createServiceSupabaseClient } from "@/lib/supabase/service";
import { isUnconfirmedJob, UNCONFIRMED_MESSAGE } from "../../../supabase/functions/_shared/publish-unconfirmed";

export interface PlannerNotificationHistoryItem {
  id: string;
  message: string;
  category: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  readAt: string | null;
}

type NotificationRow = {
  id: string;
  urgency: string;
  title: string;
  body: string | null;
  message: string | null;
  category: string | null;
  metadata: Record<string, unknown> | null;
  resource_type: string | null;
  resource_id: string | null;
  created_at: string;
  read_at: string | null;
  dismissed_at: string | null;
};

export interface ActiveFailedPost {
  id: string;
  platform: string;
  placement: string;
  scheduledFor: string | null;
  lastError: string | null;
  lastAttemptedAt: string | null;
}

const PROBLEM_NOTIFICATION_CATEGORIES = [
  "publish_unconfirmed",
  "publish_failed",
  "story_publish_failed",
  "connection_expiring",
  "connection_expired",
  "connection_disconnected",
  "connection_needs_action",
  "media_derivative_failed",
  // Scheduled event posts that break the event-order rule (the daily check in
  // src/lib/content/event-order-check.ts): the owner has to move them.
  "event_order_conflict",
  // Posts waiting on the brand's subscription.
  "publish_held",
  "platform_post_held",
  // Bookings that could not be passed to Meta.
  "capi_send_failed",
  // Post results can no longer be read.
  "post_results_stopped",
] as const;

const PROBLEM_NOTIFICATION_FILTER = `urgency.eq.urgent,category.in.(${PROBLEM_NOTIFICATION_CATEGORIES.join(",")})`;
const HEADER_BADGE_LOOKBACK_DAYS = 30;

export function isHeaderBadgeNotification(row: {
  urgency?: string | null;
  category?: string | null;
}): boolean {
  const category = row.category;
  return row.urgency === "urgent" ||
    (typeof category === "string" &&
      PROBLEM_NOTIFICATION_CATEGORIES.includes(category as typeof PROBLEM_NOTIFICATION_CATEGORIES[number]));
}

export async function listPlannerNotifications(limit = 50): Promise<PlannerNotificationHistoryItem[]> {
  const { supabase, accountId } = await requireAuthContext();

  try {
    const { data, error } = await supabase
      .from("notifications")
      .select("id, urgency, title, body, message, category, metadata, resource_type, resource_id, created_at, read_at, dismissed_at")
      .eq("account_id", accountId)
      .is("dismissed_at", null)
      .or(PROBLEM_NOTIFICATION_FILTER)
      .order("created_at", { ascending: false })
      .limit(limit)
      .returns<NotificationRow[]>();

    if (error) {
      if (isSchemaMissingError(error)) {
        return [];
      }
      throw error;
    }

    return (data ?? []).map((row) => ({
      id: row.id,
      message: row.message ?? row.title,
      category: row.category,
      metadata: row.metadata,
      createdAt: row.created_at,
      readAt: row.read_at,
    }));
  } catch (error) {
    if (isSchemaMissingError(error)) {
      return [];
    }
    throw error;
  }
}

/** Everything that happened, dismissed notices included: the history page. */
export async function listNotificationHistory(limit = 100): Promise<PlannerNotificationHistoryItem[]> {
  const { supabase, accountId } = await requireAuthContext();

  const { data, error } = await supabase
    .from("notifications")
    .select("id, urgency, title, body, message, category, metadata, resource_type, resource_id, created_at, read_at, dismissed_at")
    .eq("account_id", accountId)
    // Bookkeeping rows from the old email job, not news.
    .or("category.is.null,category.neq.publish_failed_email_sent")
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<NotificationRow[]>();

  if (error) {
    if (isSchemaMissingError(error)) return [];
    throw error;
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    message: row.message ?? row.title,
    category: row.category,
    metadata: row.metadata,
    createdAt: row.created_at,
    readAt: row.read_at ?? row.dismissed_at,
  }));
}

type FailedContentRow = {
  id: string;
  platform: string | null;
  placement: string | null;
  scheduled_for: string | null;
  updated_at: string | null;
};

type JobRow = {
  content_item_id: string;
  status: string;
  error_code: string | null;
  last_error: string | null;
  error_message: string | null;
  resolved_at: string | null;
  updated_at: string | null;
};

/**
 * Every post that needs the owner because it did not go out, once each. The
 * failed count, the failed list and the banner all come from this.
 *
 * Posts marked failed cover Facebook, Instagram, LinkedIn and Pinterest; a send
 * that could not be confirmed and a failed Google version are added from their
 * own job tables.
 */
export async function listActiveFailedPosts(limit = 100): Promise<ActiveFailedPost[]> {
  const { supabase, accountId } = await requireAuthContext();
  // Send and Google jobs are not readable by a signed-in user: read for this brand only.
  const service = createServiceSupabaseClient();

  // Any error means the check did not happen, a missing table or column included.
  const must = <T>({ data, error }: Read<T>): T[] => {
    if (!error) return data;
    console.error("[planner] failed posts could not be checked", error.message);
    throw new Error(`Failed posts could not be read: ${error.message}`);
  };

  const failed = must(
    await readAll<FailedContentRow>((from, to) =>
      supabase
        .from("content_items")
        .select("id, platform, placement, scheduled_for, updated_at")
        .eq("account_id", accountId)
        .eq("status", "failed")
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
  );

  const open = must(
    await readAll<JobRow>((from, to) =>
      supabase
        .from("publish_jobs")
        .select("content_item_id, status, error_code, last_error, error_message, resolved_at, updated_at")
        .eq("account_id", accountId)
        .in("status", ["failed", "uncertain"])
        .order("updated_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
  );

  const sends = must(
    await readAll<{ content_item_id: string; state: string; last_error: string | null; updated_at: string | null }>((from, to) =>
      service
        .from("platform_send_jobs")
        .select("content_item_id, state, last_error, updated_at")
        .eq("account_id", accountId)
        .in("state", ["failed", "uncertain"])
        .order("id")
        .range(from, to),
    ),
  );

  // Sent and skipped posts are read only where they are a problem: most are not.
  const googleRead = <T,>(state: string, column?: string, value?: string) =>
    readAll<T>((from, to) => {
      const query = service
        .from("gbp_posts")
        .select("content_item_id, state, google_state, hold_reason, last_error, updated_at")
        .eq("account_id", accountId)
        .eq("state", state);
      return (column ? query.eq(column, value!) : query).order("id").range(from, to);
    });
  type GoogleFailedRow = GoogleProblemRow & { content_item_id: string; last_error: string | null; updated_at: string | null };
  const google = [
    ...must(await googleRead<GoogleFailedRow>("failed")),
    ...must(await googleRead<GoogleFailedRow>("uncertain")),
    ...must(await googleRead<GoogleFailedRow>("skipped", "hold_reason", "too_late")),
    ...must(await googleRead<GoogleFailedRow>("sent", "google_state", "REJECTED")),
  ].filter((row) => googleProblem(row) !== null);

  // The posts those jobs belong to, when not already listed.
  const wanted = [...open, ...sends, ...google].map((row) => row.content_item_id);
  const listed = new Set(failed.map((row) => row.id));
  const missing = [...new Set(wanted.filter((id) => !listed.has(id)))];
  const others = must(
    await readChunked<FailedContentRow & { status: string }>(missing, (chunk, from, to) =>
      supabase
        .from("content_items")
        .select("id, platform, placement, scheduled_for, updated_at, status")
        .eq("account_id", accountId)
        .is("deleted_at", null)
        .in("id", chunk)
        .order("id")
        .range(from, to),
    ),
  );
  const byId = new Map([...failed, ...others].map((row) => [row.id, row]));

  const posts = new Map<string, ActiveFailedPost>();
  const add = (id: string, lastError: string | null, lastAttemptedAt: string | null, platform?: string) => {
    const content = byId.get(id);
    const key = platform ? `${platform}:${id}` : id;
    if (!content || posts.has(key)) return;
    posts.set(key, {
      id,
      platform: platform ?? content.platform ?? "unknown",
      placement: content.placement ?? "feed",
      scheduledFor: content.scheduled_for,
      lastError,
      lastAttemptedAt,
    });
  };

  for (const job of open) {
    if (job.resolved_at) continue;
    if (isUnconfirmedJob(job)) add(job.content_item_id, UNCONFIRMED_MESSAGE, job.updated_at);
    else if (listed.has(job.content_item_id)) add(job.content_item_id, job.last_error ?? job.error_message, job.updated_at);
  }
  for (const job of sends) {
    if (job.state === "uncertain" || listed.has(job.content_item_id)) add(job.content_item_id, job.last_error, job.updated_at);
  }
  // A failed post whose only jobs were archived has been dealt with.
  const archived = new Set(open.filter((job) => job.resolved_at).map((job) => job.content_item_id));
  for (const row of failed) {
    if (!archived.has(row.id)) add(row.id, null, row.updated_at);
  }
  for (const row of google) add(row.content_item_id, row.last_error, row.updated_at, "google");

  return [...posts.values()]
    .sort((a, b) => Date.parse(b.lastAttemptedAt ?? "") - Date.parse(a.lastAttemptedAt ?? ""))
    .slice(0, limit);
}

/** The number of posts in the failed list: the banner and the list cannot disagree. */
export async function getFailedPublishCount(): Promise<number> {
  return (await listActiveFailedPosts(Number.MAX_SAFE_INTEGER)).length;
}

/**
 * Count recent unread, non-dismissed problem notifications for the authenticated account.
 * Routine activity rows remain available in notification history, but should not
 * keep the global header badge permanently lit. Old problem rows remain in
 * history without keeping the global badge stuck on stale backlog.
 */
export async function getUnreadNotificationCount(): Promise<number> {
  const { supabase, accountId } = await requireAuthContext();
  const cutoffIso = new Date(Date.now() - HEADER_BADGE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();

  try {
    const { count, error } = await supabase
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("account_id", accountId)
      .is("read_at", null)
      .is("dismissed_at", null)
      .or(PROBLEM_NOTIFICATION_FILTER)
      .gte("created_at", cutoffIso);

    if (error) {
      if (isSchemaMissingError(error)) return 0;
      console.error("[notifications] getUnreadNotificationCount error:", error.message);
      return 0;
    }
    return count ?? 0;
  } catch (error) {
    if (isSchemaMissingError(error)) return 0;
    console.error("[notifications] getUnreadNotificationCount unexpected error:", error);
    return 0;
  }
}
