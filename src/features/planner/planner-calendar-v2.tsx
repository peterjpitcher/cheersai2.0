'use client';

import { startTransition, useCallback, useMemo, useState } from 'react';
import { DateTime } from 'luxon';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { detectConflicts, type Conflict } from '@/lib/scheduling/conflicts';
import type { MaterialisedSlot } from '@/lib/scheduling/materialise';
import type { ContentItem, ContentStatus } from '@/types/content';
import type { CreatablePlatform } from '@/lib/platforms/registry';
import { CalendarCell, type CalendarDisplayItem } from '@/features/planner/calendar-cell';
import { StatusFilters } from '@/features/planner/status-filters';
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
  const [statusFilter, setStatusFilter] = useState<ContentStatus[]>(
    initialStatus ? [initialStatus as ContentStatus] : [],
  );
  const [platformFilter, setPlatformFilter] = useState<CreatablePlatform[]>([]);

  // Drawer state
  const [drawerContentId, setDrawerContentId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  /** Wrap filter changes in startTransition — re-renders the entire grid (PERF-02, INP < 200ms) */
  const handleStatusChange = useCallback((statuses: ContentStatus[]) => {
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

    return merged.filter((item) => {
      // Status filter
      if (statusFilter.length > 0 && !statusFilter.includes(item.status)) {
        return false;
      }
      // Platform filter (only for ContentItem with bodyDraft). The filter offers
      // Facebook and Instagram only, so a Google tile is hidden while it is on.
      if (platformFilter.length > 0 && 'bodyDraft' in item) {
        const draft = item.bodyDraft as Record<string, unknown> | null;
        const platforms = Array.isArray(draft?.platforms) ? (draft.platforms as string[]) : [];
        if (!platforms.some((p) => platformFilter.includes(p as CreatablePlatform))) {
          return false;
        }
      }
      return true;
    });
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
          initialStatuses={initialStatus ? [initialStatus as ContentStatus] : undefined}
        />
      </div>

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

      {/* Mobile: list view (one day per row) */}
      <div className="space-y-2 md:hidden">
        {days
          .filter(({ items: dayItems }) => dayItems.length > 0)
          .map(({ date, isToday, items: dayItems }) => (
            <div
              key={date.toISODate()}
              style={{
                backgroundColor: 'var(--c-card)',
                border: '1px solid var(--c-line)',
                borderRadius: 10,
                padding: 12,
                ...(isToday ? { boxShadow: 'inset 0 0 0 2px var(--c-orange)' } : {}),
              }}
            >
              <p
                className="mb-2 text-sm font-semibold"
                style={{ color: 'var(--c-ink)' }}
              >
                {date.toFormat('cccc d LLLL')}
                {isToday && (
                  <span
                    className="ml-2 rounded-full px-2 py-0.5 text-[10px] text-white"
                    style={{ backgroundColor: 'var(--c-orange)' }}
                  >
                    Today
                  </span>
                )}
              </p>
              <div className="space-y-1">
                {dayItems.map((item) => {
                  const id = 'sourceId' in item ? item.sourceId : item.id;
                  return (
                    <button
                      key={`${id}-${date.toISODate()}`}
                      type="button"
                      onClick={() => handleItemClick(id)}
                      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:opacity-80"
                      style={{ color: 'var(--c-ink)' }}
                    >
                      <span className="flex-1 truncate">{item.title ?? 'Untitled'}</span>
                    </button>
                  );
                })}
              </div>
            </div>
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
