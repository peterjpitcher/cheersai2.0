'use client';

import { useCallback, useMemo, useState } from 'react';
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import type { ContentItem } from '@/types/content';
import type { CreatablePlatform } from '@/lib/platforms/registry';
import type { CalendarDisplayItem } from '@/features/planner/calendar-cell';
import { getPostPlatforms } from '@/lib/content/display-helpers';
import { PostDrawer } from '@/features/planner/post-drawer';
import { GooglePostDrawer } from '@/features/planner/google-post-drawer';
import { googlePostIdForTile, placeGoogleTiles } from '@/lib/google-posts/tile';
import { PostRow } from '@/features/planner/post-row';
import { matchesStatusFilter, type PlannerStatusFilterValue } from '@/features/planner/status-filter-options';
import { PlannerToolbar, usePlannerFilters, type PlannerFilters } from '@/features/planner/planner-toolbar';
import { useAuth } from '@/components/providers/auth-provider';
import { plannerRange } from '@/lib/planner/calendar-range';

export { toDesignStatus } from '@/features/planner/calendar-cell';

interface DayGroup {
  date: DateTime;
  isToday: boolean;
  items: CalendarDisplayItem[];
}

export interface PlannerAgendaProps {
  items: ContentItem[];
  /** Google posts as rows, shown beside the content items. */
  googleItems?: ContentItem[];
  month?: string;
  /** Today on the brand's clock, as the server read it (yyyy-MM-dd). */
  today?: string;
  /** The posts on screen are not the month's: nothing is said to be empty. */
  loading?: boolean;
  statusFilter?: PlannerStatusFilterValue[];
  platformFilter?: CreatablePlatform[];
  onMonthChange?: (month: string) => void;
  /** Given when the caller holds the filters, so they survive a change of view. */
  filters?: PlannerFilters;
  onFiltersChange?: (filters: PlannerFilters) => void;
}

/**
 * Agenda (list) view for the planner.
 * Groups content items by day with date headings and thin rule separators.
 * Each row is a PostRow, shared with the calendar's phone list.
 */
export function PlannerAgenda({
  items,
  googleItems,
  month,
  today,
  loading = false,
  statusFilter: initialStatuses = [],
  platformFilter: initialPlatforms = [],
  onMonthChange,
  filters: heldFilters,
  onFiltersChange,
}: PlannerAgendaProps): React.JSX.Element {
  const zone = useAuth()?.timezone ?? DEFAULT_TIMEZONE;
  const now = useMemo(
    () => (today ? DateTime.fromISO(today, { zone }) : DateTime.now().setZone(zone)),
    [today, zone],
  );
  const { monthStart, monthEnd } = useMemo(() => plannerRange(month, zone, now), [month, zone, now]);
  const [filters, setFilters] = usePlannerFilters(
    { statuses: initialStatuses, platforms: initialPlatforms },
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

  // Merge, filter, and group items by day
  const dayGroups = useMemo<DayGroup[]>(() => {
    const merged: CalendarDisplayItem[] = placeGoogleTiles<CalendarDisplayItem>([...items, ...(googleItems ?? [])]);

    // Apply filters
    const filtered = merged.filter(
      (item) =>
        matchesStatusFilter(item.status, statusFilter) &&
        (!platformFilter.length || getPostPlatforms(item).some((p) => platformFilter.includes(p))),
    );

    // Only the month shown
    const inRange = filtered.filter((item) => {
      const scheduledAt = 'scheduledAt' in item ? item.scheduledAt : null;
      if (!scheduledAt) return false;
      const dt = DateTime.fromJSDate(
        scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt as unknown as string),
        { zone },
      );
      return dt >= monthStart && dt <= monthEnd;
    });

    // Sort by scheduledAt
    inRange.sort((a, b) => {
      const aDate = 'scheduledAt' in a && a.scheduledAt ? new Date(a.scheduledAt as unknown as string).getTime() : 0;
      const bDate = 'scheduledAt' in b && b.scheduledAt ? new Date(b.scheduledAt as unknown as string).getTime() : 0;
      return aDate - bDate;
    });

    // Group by day
    const groups = new Map<string, DayGroup>();
    for (const item of inRange) {
      const scheduledAt = 'scheduledAt' in item ? item.scheduledAt : null;
      if (!scheduledAt) continue;
      const dt = DateTime.fromJSDate(
        scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt as unknown as string),
        { zone },
      );
      const key = dt.toISODate()!;

      if (!groups.has(key)) {
        groups.set(key, {
          date: dt.startOf('day'),
          isToday: dt.hasSame(now, 'day'),
          items: [],
        });
      }

      groups.get(key)!.items.push(item);
    }

    return Array.from(groups.values());
  }, [items, googleItems, statusFilter, platformFilter, monthStart, monthEnd, now, zone]);

  return (
    <div className="space-y-1">
      <PlannerToolbar monthStart={monthStart} onMonthChange={onMonthChange} filters={filters} onFiltersChange={setFilters} />

      {!loading && dayGroups.length === 0 && (
        <p className="py-16 text-center text-[15px]" style={{ color: 'var(--c-ink-3)' }}>
          {statusFilter.length || platformFilter.length
            ? 'Nothing matches these filters.'
            : `No posts in ${monthStart.toFormat('LLLL')}.`}
        </p>
      )}

      {dayGroups.map((group, groupIdx) => (
        <div key={group.date.toISODate()}>
          {/* Day heading with optional "Today" eyebrow and horizontal rule */}
          <div className="flex items-center gap-3 py-3">
            <span
              className="shrink-0 text-[15px] font-semibold"
              style={{ color: 'var(--c-ink)' }}
            >
              {group.date.toFormat('cccc d LLLL')}
            </span>
            {group.isToday && (
              <span className="eyebrow shrink-0" style={{ color: 'var(--c-orange)' }}>
                Today
              </span>
            )}
            <span
              className="flex-1"
              style={{
                height: 1,
                backgroundColor: 'var(--c-line)',
              }}
            />
          </div>

          {/* Item rows */}
          <div className="space-y-2">
            {group.items.map((item) => (
              <PostRow
                key={`${item.id}-${item.scheduledAt?.getTime() ?? 0}`}
                item={item}
                onOpen={handleItemClick}
              />
            ))}
          </div>

          {/* Separator between day groups (except last) */}
          {groupIdx < dayGroups.length - 1 && (
            <div
              className="my-1"
              style={{
                height: 1,
                backgroundColor: 'var(--c-line)',
              }}
            />
          )}
        </div>
      ))}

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
