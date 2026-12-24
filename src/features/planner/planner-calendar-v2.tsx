'use client';

import { startTransition, useCallback, useMemo, useState } from 'react';
import { DateTime } from 'luxon';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { detectConflicts, type Conflict } from '@/lib/scheduling/conflicts';
import type { MaterialisedSlot } from '@/lib/scheduling/materialise';
import type { ContentItem } from '@/types/content';
import type { CreatablePlatform } from '@/lib/platforms/registry';
import { CalendarCell, type CalendarDisplayItem } from '@/features/planner/calendar-cell';
import { StatusFilters } from '@/features/planner/status-filters';
import { PostRow } from '@/features/planner/post-row';
import { matchesStatusFilter, type PlannerStatusFilterValue } from '@/features/planner/status-filter-options';
import { getPostPlatforms } from '@/lib/content/display-helpers';
import { PostDrawer } from '@/features/planner/post-drawer';
import { GooglePostDrawer } from '@/features/planner/google-post-drawer';
import { googlePostIdForTile, placeGoogleTiles } from '@/lib/google-posts/tile';
import { Button } from '@/components/ui/button';

/** Weekday headers (Monday-first per ISO) */
const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const TOTAL_DAYS = 42; // 6 weeks x 7 days

export interface PlannerCalendarProps {
  items: ContentItem[];
  /** Google posts as tiles (src/lib/google-posts/tile.ts). Shown beside the content items, never conflict-checked. */
  googleItems?: ContentItem[];
  materialisedSlots: MaterialisedSlot[];
  month?: string; // yyyy-MM format
  showImages: boolean;
  /** Pre-select a status filter from URL search params (e.g. "failed") */
  initialStatus?: string;
  onMonthChange?: (month: string) => void;
}

/**
 * 6-week calendar grid for the planner (SCHED-01).
 *
 * Merges scheduled content items and materialised recurring slots into a unified grid.
 * Runs conflict detection and passes warnings to each cell.
 * Supports month navigation, status/platform filtering, and post detail drawer.
 */
export function PlannerCalendar({
  items,
  googleItems,
  materialisedSlots,
  month,
  showImages,
  initialStatus,
  onMonthChange,
}: PlannerCalendarProps): React.JSX.Element {
  const now = useMemo(() => DateTime.now().setZone(DEFAULT_TIMEZONE), []);

  const referenceMonth = useMemo(() => {
    if (month) {
      const parsed = DateTime.fromFormat(month, 'yyyy-MM', { zone: DEFAULT_TIMEZONE });
      if (parsed.isValid) return parsed;
    }
    return now;
  }, [month, now]);

  const monthStart = useMemo(() => referenceMonth.startOf('month'), [referenceMonth]);
  const calendarStart = useMemo(
    () => (month ? monthStart.startOf('week') : now.startOf('week')),
    [month, monthStart, now],
  );

  // Filtering state — initialise from URL param if provided
  const [statusFilter, setStatusFilter] = useState<PlannerStatusFilterValue[]>(
    initialStatus ? [initialStatus as PlannerStatusFilterValue] : [],
  );
  const [platformFilter, setPlatformFilter] = useState<CreatablePlatform[]>([]);

  // Drawer state
  const [drawerContentId, setDrawerContentId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  /** Wrap filter changes in startTransition — re-renders the entire grid (PERF-02, INP < 200ms) */
  const handleStatusChange = useCallback((statuses: PlannerStatusFilterValue[]) => {
    startTransition(() => {
      setStatusFilter(statuses);
    });
  }, []);

  const handlePlatformChange = useCallback((platforms: CreatablePlatform[]) => {
    startTransition(() => {
      setPlatformFilter(platforms);
    });
  }, []);

  // A Google post has its own drawer; the post drawer only reads content items.
  const [googleDrawerId, setGoogleDrawerId] = useState<string | null>(null);
  const [googleDrawerOpen, setGoogleDrawerOpen] = useState(false);

  const handleItemClick = useCallback((id: string) => {
    const googlePostId = googlePostIdForTile(id);
    if (googlePostId) {
      setGoogleDrawerId(googlePostId);
      setGoogleDrawerOpen(true);
      return;
    }
    setDrawerContentId(id);
    setDrawerOpen(true);
  }, []);

  // Merge and filter items
  const allDisplayItems = useMemo<CalendarDisplayItem[]>(() => {
    const merged: CalendarDisplayItem[] = placeGoogleTiles<CalendarDisplayItem>([...items, ...(googleItems ?? []), ...materialisedSlots]);

    // The platform filter does not offer Google, so a Google tile is hidden while it is on.
    return merged.filter(
      (item) =>
        matchesStatusFilter(item.status, statusFilter) &&
        (!platformFilter.length || getPostPlatforms(item).some((p) => platformFilter.includes(p))),
    );
  }, [items, googleItems, materialisedSlots, statusFilter, platformFilter]);

  // Run conflict detection on all content items
  const conflicts = useMemo(() => detectConflicts(items), [items]);

  // Build 42-day grid
  const days = useMemo(() => {
    const result: Array<{
      date: DateTime;
      isCurrentMonth: boolean;
      isToday: boolean;
      items: CalendarDisplayItem[];
      conflicts: Conflict[];
    }> = [];

    for (let i = 0; i < TOTAL_DAYS; i++) {
      const date = calendarStart.plus({ days: i });
      const isoDate = date.toISODate();

      // Items for this day
      const dayItems = allDisplayItems.filter((item) => {
        const scheduledAt = 'scheduledAt' in item ? item.scheduledAt : null;
        if (!scheduledAt) return false;
        const dt = DateTime.fromJSDate(
          scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt as unknown as string),
          { zone: DEFAULT_TIMEZONE },
        );
        return dt.toISODate() === isoDate;
      });

      // Conflicts for this day
      const dayConflicts = conflicts.filter((c) => {
        const dtA = DateTime.fromJSDate(c.itemA.scheduledAt, { zone: DEFAULT_TIMEZONE });
        return dtA.toISODate() === isoDate;
      });

      result.push({
        date,
        isCurrentMonth: date.month === monthStart.month && date.year === monthStart.year,
        isToday: date.hasSame(now, 'day'),
        items: dayItems,
        conflicts: dayConflicts,
      });
    }

    return result;
  }, [calendarStart, monthStart, now, allDisplayItems, conflicts]);

  const filtering = statusFilter.length > 0 || platformFilter.length > 0;
  const emptyRange = days.every((day) => day.items.length === 0);

  // Month navigation
  const prevMonth = monthStart.minus({ months: 1 }).toFormat('yyyy-MM');
  const nextMonth = monthStart.plus({ months: 1 }).toFormat('yyyy-MM');
  const monthLabel = monthStart.toFormat('LLLL yyyy');
  const prevMonthLabel = monthStart.minus({ months: 1 }).toFormat('LLLL yyyy');
  const nextMonthLabel = monthStart.plus({ months: 1 }).toFormat('LLLL yyyy');

  return (
    <div className="space-y-4">
      {/* In-calendar month nav + filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="max-md:min-h-11"
            type="button"
            aria-label={`Previous month, ${prevMonthLabel}`}
            onClick={() => onMonthChange?.(prevMonth)}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            Previous
          </Button>
          <span
            className="min-w-[9rem] text-center text-sm font-semibold"
            style={{ color: 'var(--c-ink)' }}
            aria-live="polite"
          >
            {monthLabel}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="max-md:min-h-11"
            type="button"
            aria-label={`Next month, ${nextMonthLabel}`}
            onClick={() => onMonthChange?.(nextMonth)}
          >
            Next
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <StatusFilters
          onStatusChange={handleStatusChange}
          onPlatformChange={handlePlatformChange}
          initialStatuses={initialStatus ? [initialStatus as PlannerStatusFilterValue] : undefined}
        />
      </div>

      {filtering && emptyRange && (
        <p role="status" className="text-sm" style={{ color: 'var(--c-ink-2)' }}>
          Nothing matches these filters.
        </p>
      )}

      {/* Desktop: 6x7 grid */}
      <div className="hidden md:block">
        {/* Weekday headers */}
        <div className="mb-2 grid grid-cols-7 gap-2">
          {WEEKDAY_HEADERS.map((day) => (
            <div
              key={day}
              className="eyebrow pl-3"
              style={{ fontSize: 10 }}
            >
              {day}
            </div>
          ))}
        </div>

        {/* Day cells */}
        <div className="grid grid-cols-7 gap-2">
          {days.map(({ date, isCurrentMonth, isToday, items: dayItems, conflicts: dayConflicts }) => (
            <CalendarCell
              key={date.toISODate()}
              date={date}
              items={dayItems}
              conflicts={dayConflicts}
              isToday={isToday}
              isMuted={!isCurrentMonth}
              showImages={showImages}
              onItemClick={handleItemClick}
            />
          ))}
        </div>
      </div>

      {/* Phone: one row per post, grouped by day. The bottom padding clears the fixed menu. */}
      <div className="space-y-4 pb-4 md:hidden" data-testid="planner-phone-list">
        {emptyRange && !filtering && (
          <div className="flex flex-col items-center gap-3 py-8 text-sm" style={{ color: 'var(--c-ink-3)' }}>
            <p>No posts in this period.</p>
            <Button variant="primary" size="md" className="min-h-11" asChild>
              <Link href="/create">Add a post</Link>
            </Button>
          </div>
        )}
        {days
          .filter(({ items: dayItems }) => dayItems.length > 0)
          .map(({ date, isToday, items: dayItems }) => (
            <section key={date.toISODate()} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>
                  {date.toFormat('cccc d LLLL')}
                  {isToday && (
                    <span className="ml-2 rounded-full px-2 py-0.5 text-[10px] text-white" style={{ backgroundColor: 'var(--c-orange)' }}>
                      Today
                    </span>
                  )}
                </p>
                <Link
                  href="/create"
                  aria-label={`Create post for ${date.toFormat('d LLLL')}`}
                  className="flex size-11 shrink-0 items-center justify-center rounded-full"
                  style={{ border: '1.5px dashed var(--c-line-2)', color: 'var(--c-ink-3)' }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                </Link>
              </div>
              {dayItems.map((item) => (
                <PostRow
                  key={`${'sourceId' in item ? item.sourceId : item.id}-${item.scheduledAt?.getTime() ?? 0}`}
                  item={item}
                  showImage={showImages}
                  onOpen={handleItemClick}
                />
              ))}
            </section>
          ))}
      </div>

      {/* Post detail drawer */}
      <PostDrawer
        contentId={drawerContentId}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
      />

      {/* Google post drawer: the same click as a Facebook or Instagram tile */}
      <GooglePostDrawer googlePostId={googleDrawerId} open={googleDrawerOpen} onOpenChange={setGoogleDrawerOpen} />
    </div>
  );
}
