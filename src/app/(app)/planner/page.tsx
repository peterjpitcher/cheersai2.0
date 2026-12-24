import { Suspense } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import type { ContentItem } from '@/types/content';
import { getContentForCalendar, getContentByAccount } from '@/lib/content/queries';
import { resolveThumbnails } from '@/lib/media/resolve-thumbnails';
import { loadGoogleTiles } from '@/lib/google-posts/planner-tiles';
import { materialiseRecurring } from '@/lib/scheduling/materialise';
import { PlannerSkeleton } from '@/features/planner/planner-skeleton';
import { requireAuthContext } from '@/lib/auth/server';
import { getFailedPublishCount, listActiveFailedPosts, listPlannerNotifications, type ActiveFailedPost } from '@/lib/planner/notifications';
import { AttentionNeededBanner } from '@/features/planner/attention-needed-banner';
import { PlannerShell } from '@/features/planner/planner-shell';
import { SetupChecklist } from '@/features/planner/setup-checklist';
import { getSetupProgress } from '@/lib/onboarding/setup-progress';
import { getFirstPostHelpHref } from '@/lib/help/first-post';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { STATUS_QUERY_ALIASES } from '@/features/planner/status-filter-options';
import type { PlannerActivityItem } from '@/features/planner/activity-feed';
import { formatUkDateTime } from '@/lib/utils/date';
import { publishFailureText } from '@/lib/publishing/failure-messages';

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
  const { accountId, role } = await requireAuthContext();

  // Compute display values for header
  const now = DateTime.now().setZone(DEFAULT_TIMEZONE);
  const referenceMonth = monthParam
    ? DateTime.fromFormat(monthParam, 'yyyy-MM', { zone: DEFAULT_TIMEZONE })
    : now;
  const effectiveMonth = referenceMonth.isValid ? referenceMonth : now;
  const dayLine = now.toFormat("cccc d LLLL");

  // Fetch attention banner count and initial feed events in parallel. These
  // lookups fall back quietly, but a sign-in redirect from them still goes through.
  const [failedCount, notifications, activeFailedPosts, setupProgress, helpHref] = await Promise.all([
    getFailedPublishCount().catch((error: unknown) => {
      unstable_rethrow(error);
      return 0;
    }),
    listPlannerNotifications(20).catch((error: unknown) => {
      unstable_rethrow(error);
      return [];
    }),
    failedFilterActive
      ? listActiveFailedPosts(100).catch((error: unknown) => {
          unstable_rethrow(error);
          return [];
        })
      : Promise.resolve([]),
    // A lookup failure just hides the checklist; it is guidance, not a gate.
    getSetupProgress(createServiceSupabaseClient(), accountId).catch(() => null),
    // The first-post article link follows the sign-up switch (null while it is off or unreadable).
    getFirstPostHelpHref().catch(() => null),
  ]);
  const firstPostHelpHref = setupProgress?.show ? helpHref : null;

  // Map server notifications to PlannerActivityItem[] for the feed
  const initialEvents: PlannerActivityItem[] = notifications.map((n) => ({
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
      <AttentionNeededBanner accountId={accountId} initialCount={failedCount} />

      {setupProgress ? (
        <SetupChecklist progress={setupProgress} isOwner={role === 'owner'} firstPostHelpHref={firstPostHelpHref} />
      ) : null}

      {failedFilterActive ? (
        <FailedPostsList posts={activeFailedPosts} />
      ) : null}

      {/* Suspense boundary isolates data-fetching to PlannerCalendarLoader only (PERF-01) */}
      <Suspense fallback={<PlannerSkeleton />}>
        <PlannerCalendarLoader
          month={monthParam}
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
        No active failed posts.
      </section>
    );
  }

  return (
    <section className="rounded-lg border p-4" style={{ borderColor: 'var(--c-line)', backgroundColor: 'var(--c-card)' }}>
      <h2 className="text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>
        Active failed posts
      </h2>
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
                <span style={{ color: 'var(--c-ink-3)' }}> · {formatUkDateTime(post.scheduledFor)}</span>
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

/**
 * Server component that fetches calendar data and passes to the client shell.
 * Separated to enable Suspense streaming.
 */
async function PlannerCalendarLoader({
  month,
  view,
  showImages,
  initialStatus,
  dayLine,
  displayMonth,
  accountId,
  initialEvents,
}: {
  month?: string;
  view?: string;
  showImages: boolean;
  initialStatus?: string;
  dayLine: string;
  displayMonth: string;
  accountId: string;
  initialEvents: PlannerActivityItem[];
}) {
  const now = DateTime.now().setZone(DEFAULT_TIMEZONE);
  const referenceMonth = month
    ? DateTime.fromFormat(month, 'yyyy-MM', { zone: DEFAULT_TIMEZONE })
    : now;
  const effectiveMonth = referenceMonth.isValid ? referenceMonth : now;

  // Calculate 6-week calendar range
  const monthStart = effectiveMonth.startOf('month');
  const isExplicitMonth = Boolean(month && referenceMonth.isValid);
  const calendarStart = isExplicitMonth ? monthStart.startOf('week') : now.startOf('week');
  const calendarEnd = calendarStart.plus({ weeks: 6 }).minus({ days: 1 }).endOf('day');

  const startDate = calendarStart.toISO()!;
  const endDate = calendarEnd.toISO()!;

  // Fetch scheduled items and recurring campaigns in parallel. A failed read
  // says so rather than showing an empty calendar.
  let calendarItems: ContentItem[];
  let recurringItems: ContentItem[];
  try {
    [calendarItems, recurringItems] = await Promise.all([
      getContentForCalendar(accountId, startDate, endDate),
      getContentByAccount(accountId, { status: ['scheduled', 'approved', 'draft'] }),
    ]);
  } catch (error) {
    unstable_rethrow(error);
    createLogger('planner').error('Planner posts could not be loaded', toLoggableError(error), { accountId });
    return (
      <p role="alert" className="rounded-lg border p-4 text-sm" style={{ borderColor: 'var(--c-claret)', color: 'var(--c-claret)' }}>
        Your posts could not be loaded. Refresh the page to try again.
      </p>
    );
  }

  // Resolve thumbnails for all content items via signed Storage URLs
  const allContentIds = [
    ...calendarItems.map((i) => i.id),
    ...recurringItems.map((i) => i.id),
  ];
  const placementByContentId = new Map(
    [...calendarItems, ...recurringItems].map((item) => [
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
  const googleItems = await loadGoogleTiles(await requireAuthContext(), {
    calendarItems,
    startIso: startDate,
    endIso: endDate,
    thumbnails,
    resolveMissingThumbnails: (ids) =>
      resolveThumbnails(ids, { accountId, placementByContentId: new Map(ids.map((id) => [id, 'feed' as const])) }),
  });

  // Filter to weekly_recurring items for materialisation
  const recurring = recurringItems.filter(
    (item) => item.contentType === 'weekly_recurring',
  );

  // Materialise recurring items into individual calendar slots
  const materialisedSlots = materialiseRecurring(
    recurring,
    calendarStart,
    calendarEnd,
    thumbnails,
  );

  // Compute summary counts for header
  const allItems = [...calendarItems, ...materialisedSlots];
  const scheduledCount = allItems.filter((i) => i.status === 'scheduled' || i.status === 'approved').length;
  const needAttentionCount = allItems.filter((i) => i.status === 'failed' || i.status === 'review').length;

  return (
    <PlannerShell
      items={calendarItems}
      googleItems={googleItems}
      materialisedSlots={materialisedSlots}
      month={month}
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
  );
}
