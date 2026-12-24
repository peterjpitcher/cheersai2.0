'use client';

import { useCallback, useMemo, useState } from 'react';
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import type { MaterialisedSlot } from '@/lib/scheduling/materialise';
import type { ContentItem } from '@/types/content';
import type { CreatablePlatform } from '@/lib/platforms/registry';
import type { CalendarDisplayItem } from '@/features/planner/calendar-cell';
import { getPostPlatforms } from '@/lib/content/display-helpers';
import { PostDrawer } from '@/features/planner/post-drawer';
import { GooglePostDrawer } from '@/features/planner/google-post-drawer';
import { googlePostIdForTile, placeGoogleTiles } from '@/lib/google-posts/tile';
import { PostRow } from '@/features/planner/post-row';
import { matchesStatusFilter, type PlannerStatusFilterValue } from '@/features/planner/status-filter-options';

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
  materialisedSlots: MaterialisedSlot[];
  month?: string;
  statusFilter?: PlannerStatusFilterValue[];
  platformFilter?: CreatablePlatform[];
}

/**
 * Agenda (list) view for the planner.
 * Groups content items by day with date headings and thin rule separators.
 * Each row is a PostRow, shared with the calendar's phone list.
 */
export function PlannerAgenda({
  items,
  googleItems,
  materialisedSlots,
  month,
  statusFilter = [],
  platformFilter = [],
}: PlannerAgendaProps): React.JSX.Element {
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
  const calendarEnd = useMemo(() => calendarStart.plus({ weeks: 6 }).minus({ days: 1 }).endOf('day'), [calendarStart]);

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
    const merged: CalendarDisplayItem[] = placeGoogleTiles<CalendarDisplayItem>([...items, ...(googleItems ?? []), ...materialisedSlots]);

    // Apply filters
    const filtered = merged.filter(
      (item) =>
        matchesStatusFilter(item.status, statusFilter) &&
        (!platformFilter.length || getPostPlatforms(item).some((p) => platformFilter.includes(p))),
    );

    // Filter to items within the calendar range
    const inRange = filtered.filter((item) => {
      const scheduledAt = 'scheduledAt' in item ? item.scheduledAt : null;
      if (!scheduledAt) return false;
      const dt = DateTime.fromJSDate(
        scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt as unknown as string),
        { zone: DEFAULT_TIMEZONE },
      );
      return dt >= calendarStart && dt <= calendarEnd;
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
        { zone: DEFAULT_TIMEZONE },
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
  }, [items, googleItems, materialisedSlots, statusFilter, platformFilter, calendarStart, calendarEnd, now]);

  if (dayGroups.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center py-16"
        style={{ color: 'var(--c-ink-3)' }}
      >
        <p className="text-[15px]">
          {statusFilter.length || platformFilter.length ? 'Nothing matches these filters.' : 'No posts scheduled for this period.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-1">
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
                key={`${'sourceId' in item ? item.sourceId : item.id}-${item.scheduledAt?.getTime() ?? 0}`}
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
