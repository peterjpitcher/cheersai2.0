'use client';

import { useCallback, useMemo, useState } from 'react';
import { DateTime } from 'luxon';
import Link from 'next/link';
import { Plus } from 'lucide-react';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { detectConflicts, type Conflict } from '@/lib/scheduling/conflicts';
import type { ContentItem } from '@/types/content';
import { CalendarCell, type CalendarDisplayItem } from '@/features/planner/calendar-cell';
import { PlannerToolbar, usePlannerFilters, type PlannerFilters } from '@/features/planner/planner-toolbar';
import { useAuth } from '@/components/providers/auth-provider';
import { GRID_DAYS, plannerRange } from '@/lib/planner/calendar-range';
import { PostRow } from '@/features/planner/post-row';
import { matchesStatusFilter, type PlannerStatusFilterValue } from '@/features/planner/status-filter-options';
import { getPostPlatforms } from '@/lib/content/display-helpers';
import { PostDrawer } from '@/features/planner/post-drawer';
import { GooglePostDrawer } from '@/features/planner/google-post-drawer';
import { googlePostIdForTile, placeGoogleTiles } from '@/lib/google-posts/tile';
import { Button } from '@/components/ui/button';

/** Weekday headers (Monday-first per ISO) */
const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface PlannerCalendarProps {
  items: ContentItem[];
  /** Google posts as tiles (src/lib/google-posts/tile.ts). Shown beside the content items, never conflict-checked. */
  googleItems?: ContentItem[];
  month?: string; // yyyy-MM format
  showImages: boolean;
  /** Pre-select a status filter from URL search params (e.g. "failed") */
  initialStatus?: string;
  onMonthChange?: (month: string) => void;
  /** Today on the brand's clock, as the server read it (yyyy-MM-dd). */
  today?: string;
  /** The posts on screen are not the month's: nothing is said to be empty. */
  loading?: boolean;
  /** Given when the caller holds the filters, so they survive a change of view. */
  filters?: PlannerFilters;
  onFiltersChange?: (filters: PlannerFilters) => void;
}

/**
 * Month grid for the planner (SCHED-01): the current month unless another is chosen.
 *
 * Merges scheduled content items into a grid.
 * Runs conflict detection and passes warnings to each cell.
 * Supports month navigation, status/platform filtering, and post detail drawer.
 */
export function PlannerCalendar({
  items,
  googleItems,
  month,
  showImages,
  initialStatus,
  onMonthChange,
  today,
  loading = false,
  filters: heldFilters,
  onFiltersChange,
}: PlannerCalendarProps): React.JSX.Element {
  const zone = useAuth()?.timezone ?? DEFAULT_TIMEZONE;
  const now = useMemo(
    () => (today ? DateTime.fromISO(today, { zone }) : DateTime.now().setZone(zone)),
    [today, zone],
  );
  const { monthStart, gridStart } = useMemo(() => plannerRange(month, zone, now), [month, zone, now]);

  const [filters, setFilters] = usePlannerFilters(
    { statuses: initialStatus ? [initialStatus as PlannerStatusFilterValue] : [], platforms: [] },
    heldFilters,
    onFiltersChange,
  );
  const { statuses: statusFilter, platforms: platformFilter } = filters;

  // Drawer state
  const [drawerContentId, setDrawerContentId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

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
    const merged: CalendarDisplayItem[] = placeGoogleTiles<CalendarDisplayItem>([...items, ...(googleItems ?? [])]);

    // The platform filter does not offer Google, so a Google tile is hidden while it is on.
    return merged.filter(
      (item) =>
        matchesStatusFilter(item.status, statusFilter) &&
        (!platformFilter.length || getPostPlatforms(item).some((p) => platformFilter.includes(p))),
    );
  }, [items, googleItems,  statusFilter, platformFilter]);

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

    for (let i = 0; i < GRID_DAYS; i++) {
      const date = gridStart.plus({ days: i });
      const isoDate = date.toISODate();

      // Items for this day
      const dayItems = allDisplayItems.filter((item) => {
        const scheduledAt = 'scheduledAt' in item ? item.scheduledAt : null;
        if (!scheduledAt) return false;
        const dt = DateTime.fromJSDate(
          scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt as unknown as string),
          { zone },
        );
        return dt.toISODate() === isoDate;
      });

      // Conflicts for this day
      const dayConflicts = conflicts.filter((c) => {
        const dtA = DateTime.fromJSDate(c.itemA.scheduledAt, { zone });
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
  }, [gridStart, monthStart, now, zone, allDisplayItems, conflicts]);

  const filtering = statusFilter.length > 0 || platformFilter.length > 0;
  const emptyRange = days.every((day) => day.items.length === 0);

  const monthEmpty = days.every((day) => !day.isCurrentMonth || day.items.length === 0);

  return (
    <div className="space-y-4">
      <PlannerToolbar monthStart={monthStart} onMonthChange={onMonthChange} filters={filters} onFiltersChange={setFilters} />

      {!loading && filtering && emptyRange && (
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
        {!loading && monthEmpty && !filtering && (
          <div className="flex flex-col items-center gap-3 py-8 text-sm" style={{ color: 'var(--c-ink-3)' }}>
            <p>No posts in {monthStart.toFormat('LLLL')}.</p>
            <Button variant="primary" size="md" className="min-h-11" asChild>
              <Link href="/create">Add a post</Link>
            </Button>
          </div>
        )}
        {days
          // Today is listed even when empty, so it can always be found.
          .filter(({ isToday, items: dayItems }) => dayItems.length > 0 || (isToday && !filtering))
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
                {date >= now.startOf('day') && (
                  <Link
                    href={`/create?date=${date.toISODate()}`}
                    aria-label={`Create post for ${date.toFormat('d LLLL')}`}
                    className="flex size-11 shrink-0 items-center justify-center rounded-full"
                    style={{ border: '1.5px dashed var(--c-line-2)', color: 'var(--c-ink-3)' }}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                  </Link>
                )}
              </div>
              {!loading && dayItems.length === 0 && (
                <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>Nothing planned today.</p>
              )}
              {dayItems.map((item) => (
                <PostRow
                  key={`${item.id}-${item.scheduledAt?.getTime() ?? 0}`}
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
