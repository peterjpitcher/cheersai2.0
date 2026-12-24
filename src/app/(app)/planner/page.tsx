import type { Metadata } from 'next';
import { Suspense } from 'react';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import type { ContentItem } from '@/types/content';
import { getContentForCalendar } from '@/lib/content/queries';
import { resolveThumbnails } from '@/lib/media/resolve-thumbnails';
import { loadGoogleTiles } from '@/lib/google-posts/planner-tiles';
import { PlannerSkeleton } from '@/features/planner/planner-skeleton';
import { requireAuthContext } from '@/lib/auth/server';
import { getFailedPublishCount, listActiveFailedPosts, listPlannerNotifications, type ActiveFailedPost } from '@/lib/planner/notifications';
import { PanelError } from '@/components/layout/route-states';
import { AttentionNeededBanner } from '@/features/planner/attention-needed-banner';
import { PlannerShell } from '@/features/planner/planner-shell';
import { plannerRange } from '@/lib/planner/calendar-range';
import { loadSendHolds } from '@/lib/planner/send-states';
import { SetupChecklist } from '@/features/planner/setup-checklist';
import { getSetupProgress } from '@/lib/onboarding/setup-progress';
import { getFirstPostHelpHref } from '@/lib/help/first-post';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { STATUS_QUERY_ALIASES } from '@/features/planner/status-filter-options';
import type { PlannerActivityItem } from '@/features/planner/activity-feed';
import { formatUkShortDateTime } from '@/lib/utils/date';
import { publishFailureText } from '@/lib/publishing/failure-messages';

export const metadata: Metadata = { title: 'Planner | Cheers' };

/** Force dynamic rendering — planner shows personalised data (PERF-01) */
export const dynamic = 'force-dynamic';

interface PlannerPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PlannerPage({ searchParams }: PlannerPageProps) {
  const params = searchParams ? await searchParams : {};
  const monthParam = typeof params.month === 'string' ? params.month.trim() : undefined;
  const viewParam = typeof params.view === 'string' ? params.view : undefined;
  const showImagesParam = params.show_images !== 'false';
  const rawStatusParam = typeof params.status === 'string' ? params.status : undefined;
  // An address naming no known status filters nothing.
  const statusParam =
    rawStatusParam && Object.hasOwn(STATUS_QUERY_ALIASES, rawStatusParam)
      ? STATUS_QUERY_ALIASES[rawStatusParam]
      : undefined;
  const failedFilterActive = statusParam === 'failed';

  // Resolve the active brand here, before any query. The (app) layout's auth
  // redirect does not protect this page: layouts and pages render in parallel,
  // so a signed-out visit used to reach the content queries with a blank
  // account id (Postgres 22P02 on every visit). This redirects instead.
  const { accountId, role, user } = await requireAuthContext();
  const timezone = user?.timezone ?? DEFAULT_TIMEZONE;

  // Compute display values for header, on the brand's clock
  const now = DateTime.now().setZone(timezone);
  const referenceMonth = monthParam
    ? DateTime.fromFormat(monthParam, 'yyyy-MM', { zone: timezone })
    : now;
  const effectiveMonth = referenceMonth.isValid ? referenceMonth : now;
  const dayLine = now.toFormat("cccc d LLLL");

  // Fetch attention banner count and initial feed events in parallel. A failed
  // read is said on the page, never shown as "nothing to do", and a sign-in
  // redirect from any of them still goes through.
  const unread = (error: unknown) => {
    unstable_rethrow(error);
    createLogger('planner').error('Planner alerts could not be loaded', toLoggableError(error), { accountId });
    return null;
  };
  const [failedCount, notifications, activeFailedPosts, setupProgress, helpHref] = await Promise.all([
    getFailedPublishCount().catch(unread),
    listPlannerNotifications(20).catch(unread),
    failedFilterActive ? listActiveFailedPosts(100).catch(unread) : Promise.resolve([]),
    // A lookup failure just hides the checklist; it is guidance, not a gate.
    getSetupProgress(createServiceSupabaseClient(), accountId).catch(() => null),
    // The first-post article link follows the sign-up switch (null while it is off or unreadable).
    getFirstPostHelpHref().catch(() => null),
  ]);
  const firstPostHelpHref = setupProgress?.show ? helpHref : null;

  // Map server notifications to PlannerActivityItem[] for the feed
  const initialEvents: PlannerActivityItem[] = (notifications ?? []).map((n) => ({
    id: n.id,
    message: n.message,
    timestamp: n.createdAt,
    level: 'info' as const,
    category: n.category,
    metadata: n.metadata,
    readAt: n.readAt,
  }));

  return (
    <div className="flex h-full flex-col gap-6">
      {/* Attention Needed banner — shows failed publish count with realtime updates */}
      <AttentionNeededBanner accountId={accountId} initialCount={failedCount ?? 0} />
      {failedCount === null || activeFailedPosts === null ? <PanelError what="Your failed posts" /> : null}
      {notifications === null ? <PanelError what="Your notifications" /> : null}

      {setupProgress ? (
        <SetupChecklist progress={setupProgress} isOwner={role === 'owner'} firstPostHelpHref={firstPostHelpHref} />
      ) : null}

      {failedFilterActive && activeFailedPosts !== null ? (
        <FailedPostsList posts={activeFailedPosts} />
      ) : null}

      {/* Suspense boundary isolates data-fetching to PlannerCalendarLoader only (PERF-01) */}
      <Suspense fallback={<PlannerSkeleton />}>
        <PlannerCalendarLoader
          month={monthParam}
          timezone={timezone}
          today={now.toISODate() ?? ''}
          view={viewParam}
          showImages={showImagesParam}
          initialStatus={failedFilterActive ? undefined : statusParam}
          dayLine={dayLine}
          displayMonth={effectiveMonth.toFormat('LLLL')}
          accountId={accountId}
          initialEvents={initialEvents}
        />
      </Suspense>
    </div>
  );
}

function FailedPostsList({ posts }: { posts: ActiveFailedPost[] }) {
  if (!posts.length) {
    return (
      <section className="rounded-lg border border-dashed p-4 text-sm" style={{ borderColor: 'var(--c-line)', color: 'var(--c-ink-3)' }}>
        No active failed posts. <ShowAllPosts />
      </section>
    );
  }

  return (
    <section className="rounded-lg border p-4" style={{ borderColor: 'var(--c-line)', backgroundColor: 'var(--c-card)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>
          Active failed posts
        </h2>
        <ShowAllPosts />
      </div>
      <div className="mt-3 divide-y" style={{ borderColor: 'var(--c-line)' }}>
        {posts.map((post) => {
          // Plain words; Meta's own text stays in the database (tasks/SPEC-plain-publish-failures.md).
          // Not truncated: the second sentence is what the owner should do next.
          const failureText = publishFailureText({
            error: post.lastError,
            platform: post.platform,
            placement: post.placement,
          });
          return (
            <a
              key={post.id}
              href={`/planner/${post.id}`}
              className="block py-3 text-sm hover:underline"
              style={{ color: 'var(--c-ink)' }}
            >
              <span className="font-medium capitalize">{post.platform} {post.placement}</span>
              {post.scheduledFor ? (
                <span style={{ color: 'var(--c-ink-3)' }}> · {formatUkShortDateTime(post.scheduledFor)}</span>
              ) : null}
              {failureText ? (
                <span className="mt-1 block" style={{ color: 'var(--c-claret)' }}>
                  {failureText}
                </span>
              ) : null}
            </a>
          );
        })}
      </div>
    </section>
  );
}

/** The way out of the failed filter that the address carries. */
function ShowAllPosts() {
  return (
    <Link href="/planner" className="inline-flex min-h-11 items-center text-sm font-medium underline">
      Show all posts
    </Link>
  );
}

/**
 * Server component that fetches calendar data and passes to the client shell.
 * Separated to enable Suspense streaming.
 */
async function PlannerCalendarLoader({
  month,
  timezone,
  today,
  view,
  showImages,
  initialStatus,
  dayLine,
  displayMonth,
  accountId,
  initialEvents,
}: {
  month?: string;
  timezone: string;
  today: string;
  view?: string;
  showImages: boolean;
  initialStatus?: string;
  dayLine: string;
  displayMonth: string;
  accountId: string;
  initialEvents: PlannerActivityItem[];
}) {
  // The same days the calendar draws, in the brand's zone. The browser is told
  // which month and day these are, so a tab left open does not work out its own.
  const { monthStart, gridStart, gridEnd } = plannerRange(month, timezone, DateTime.fromISO(today, { zone: timezone }));
  const startDate = gridStart.toISO()!;
  const endDate = gridEnd.toISO()!;

  // Every post on the calendar is its own row, weekly ones included. A failed
  // read says so rather than showing an empty calendar.
  // The planner itself stays, so an open post and what was typed in it survive.
  let calendarItems: ContentItem[] = [];
  let loadFailed = false;
  try {
    calendarItems = await getContentForCalendar(accountId, startDate, endDate);
  } catch (error) {
    unstable_rethrow(error);
    createLogger('planner').error('Planner posts could not be loaded', toLoggableError(error), { accountId });
    loadFailed = true;
  }

  // Resolve thumbnails for all content items via signed Storage URLs
  const allContentIds = calendarItems.map((i) => i.id);
  const placementByContentId = new Map(
    calendarItems.map((item) => [
      item.id,
      item.placement ?? (item.contentType === 'story' ? 'story' : 'feed'),
    ]),
  );
  const thumbnails = await resolveThumbnails(allContentIds, { accountId, placementByContentId });

  // Merge signed URLs into calendar items
  for (const item of calendarItems) {
    item.thumbnailUrl = thumbnails.get(item.id) ?? null;
  }

  // Google posts as their own tiles (hidden, and nothing Google read, unless
  // the brand's Google switch is on). A failed read shows the planner without them.
  const googleItems = loadFailed ? [] : await loadGoogleTiles(await requireAuthContext(), {
    calendarItems,
    startIso: startDate,
    endIso: endDate,
    thumbnails,
    resolveMissingThumbnails: (ids) =>
      resolveThumbnails(ids, { accountId, placementByContentId: new Map(ids.map((id) => [id, 'feed' as const])) }),
  });

  // Held and unconfirmed posts look scheduled or publishing until their jobs are
  // read. A failed read is said on the page.
  let holdsUnread = false;
  try {
    const holds = await loadSendHolds(accountId, calendarItems);
    calendarItems = calendarItems.map((item) => ({ ...item, sendHold: holds.get(item.id) ?? null }));
  } catch (error) {
    unstable_rethrow(error);
    createLogger('planner').error('Planner send states could not be loaded', toLoggableError(error), { accountId });
    holdsUnread = true;
  }

  // Compute summary counts for header
  const scheduledCount = calendarItems.filter((i) => i.status === 'scheduled' || i.status === 'approved').length;
  const needAttentionCount = calendarItems.filter((i) => i.status === 'failed' || i.status === 'review').length;

  return (
    <>
    {loadFailed ? (
      <p role="alert" className="rounded-lg border p-4 text-sm" style={{ borderColor: 'var(--c-claret)', color: 'var(--c-claret)' }}>
        Your posts could not be loaded. Refresh the page to try again.
      </p>
    ) : null}
    {holdsUnread ? <PanelError what="Which posts are held" /> : null}
    <PlannerShell
      items={calendarItems}
      googleItems={googleItems}
      month={monthStart.toFormat('yyyy-MM')}
      today={today}
      loadFailed={loadFailed}
      initialView={view === 'list' ? 'list' : 'cal'}
      initialShowImages={showImages}
      initialStatus={initialStatus}
      dayLine={dayLine}
      displayMonth={displayMonth}
      scheduledCount={scheduledCount}
      needAttentionCount={needAttentionCount}
      accountId={accountId}
      initialEvents={initialEvents}
    />
    </>
  );
}
