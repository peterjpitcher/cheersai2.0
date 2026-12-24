'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { DateTime } from 'luxon';
import { Calendar, List, Image, Plus } from 'lucide-react';

import type { ContentItem } from '@/types/content';
import type { PlannerActivityItem } from '@/features/planner/activity-feed';
import { DEFAULT_TIMEZONE } from '@/lib/constants';

import type { PlannerStatusFilterValue } from '@/features/planner/status-filter-options';
import { PlannerCalendar } from '@/features/planner/planner-calendar-v2';
import { PlannerAgenda } from '@/features/planner/planner-agenda';
import type { PlannerFilters } from '@/features/planner/planner-toolbar';
import { PlannerActivityFeed } from '@/features/planner/activity-feed';
import { StatusDrawer } from '@/components/layout/status-drawer';

import { Segmented } from '@/components/ui/segmented';
import { useAuth } from '@/components/providers/auth-provider';
import { ToggleChip } from '@/components/ui/toggle-chip';
import { Button } from '@/components/ui/button';

const VIEW_OPTIONS = [
  { value: 'cal', label: 'Calendar', icon: Calendar },
  { value: 'list', label: 'Agenda', icon: List },
];

export interface PlannerShellProps {
  items: ContentItem[];
  /** Google posts as tiles, shown beside the content items. */
  googleItems?: ContentItem[];
  month?: string;
  initialView: 'cal' | 'list';
  initialShowImages: boolean;
  initialStatus?: string;
  dayLine: string;
  displayMonth: string;
  scheduledCount: number;
  needAttentionCount: number;
  accountId: string;
  initialEvents: PlannerActivityItem[];
}

/**
 * Client-side planner shell: header with controls, Segmented toggle for
 * calendar vs agenda, and image toggle chip. Renders either PlannerCalendar
 * or PlannerAgenda based on the current view.
 */
export function PlannerShell({
  items,
  googleItems,
  month,
  initialView,
  initialShowImages,
  initialStatus,
  dayLine,
  displayMonth,
  scheduledCount,
  needAttentionCount,
  accountId,
  initialEvents,
}: PlannerShellProps): React.JSX.Element {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [view, setView] = useState<string>(initialView);
  const [showImages, setShowImages] = useState(initialShowImages);
  const businessName = useAuth()?.businessName;
  const [displayedMonth, setDisplayedMonth] = useState<string | undefined>(month);

  useEffect(() => {
    setDisplayedMonth(month);
  }, [month]);

  const activeDisplayMonth = useMemo(() => {
    const parsed = displayedMonth
      ? DateTime.fromFormat(displayedMonth, 'yyyy-MM', { zone: DEFAULT_TIMEZONE })
      : null;
    return parsed?.isValid ? parsed.toFormat('LLLL') : displayMonth;
  }, [displayMonth, displayedMonth]);

  // Filters live here so they survive a change of view.
  const [filters, setFilters] = useState<PlannerFilters>({
    statuses: initialStatus ? [initialStatus as PlannerStatusFilterValue] : [],
    platforms: [],
  });
  // Once the owner changes them, a status left in the address must not come back.
  const filtersChanged = useRef(false);
  const [isLoadingMonth, startMonthChange] = useTransition();

  useEffect(() => {
    if (!initialStatus) return;
    filtersChanged.current = false;
    setFilters((current) => ({ ...current, statuses: [initialStatus as PlannerStatusFilterValue] }));
  }, [initialStatus]);

  const buildHref = useCallback(
    (next: { view?: string; images?: boolean }) => {
      const params = new URLSearchParams(searchParams.toString());
      if ((next.view ?? view) === 'list') params.set('view', 'list');
      else params.delete('view');
      if (next.images ?? showImages) params.delete('show_images');
      else params.set('show_images', 'false');
      if (filtersChanged.current) params.delete('status');
      return params;
    },
    [searchParams, showImages, view],
  );

  const toPath = (params: URLSearchParams) => (params.size ? `/planner?${params.toString()}` : '/planner');

  // How the planner looks is all in the browser: the address is updated in
  // place, so nothing is read from the server again.
  const handleViewChange = useCallback(
    (newView: string) => {
      setView(newView);
      window.history.replaceState(null, '', toPath(buildHref({ view: newView })));
    },
    [buildHref],
  );

  const handleImageToggle = useCallback(() => {
    setShowImages(!showImages);
    window.history.replaceState(null, '', toPath(buildHref({ images: !showImages })));
  }, [buildHref, showImages]);

  const handleFiltersChange = useCallback(
    (next: PlannerFilters) => {
      setFilters(next);
      filtersChanged.current = true;
      if (searchParams.has('status')) window.history.replaceState(null, '', toPath(buildHref({})));
    },
    [buildHref, searchParams],
  );

  // Another month is another set of posts, so this one does go to the server.
  const handleMonthChange = useCallback(
    (newMonth: string) => {
      setDisplayedMonth(newMonth);
      const params = buildHref({});
      params.set('month', newMonth);
      startMonthChange(() => router.push(toPath(params), { scroll: false }));
    },
    [buildHref, router],
  );

  const handleTodayClick = useCallback(() => {
    const params = buildHref({});
    params.delete('month');
    setDisplayedMonth(undefined);
    startMonthChange(() => router.push(toPath(params), { scroll: false }));
  }, [buildHref, router]);

  // Build summary line
  const summaryParts: string[] = [];
  if (scheduledCount > 0) summaryParts.push(`${scheduledCount} post${scheduledCount !== 1 ? 's' : ''} scheduled`);
  if (needAttentionCount > 0) summaryParts.push(`${needAttentionCount} need your eye`);
  const summaryLine = summaryParts.join(' · ');

  return (
    <>
      {/* ── Planner header ── */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        {/* Left side: eyebrow + h1 + summary */}
        <div className="min-w-0">
          <p className="eyebrow">
            {dayLine}
          </p>
          <h1
            className="mt-1 text-[22px] font-semibold leading-tight"
            style={{ color: 'var(--c-ink)' }}
          >
            <span style={{ color: 'var(--c-orange)' }}>{activeDisplayMonth}</span>
            {businessName ? ` at ${businessName}` : ''}
          </h1>
          {summaryLine && (
            <p
              className="mt-1 text-[14px]"
              style={{ color: 'var(--c-ink-2)' }}
            >
              {summaryLine}
            </p>
          )}
        </div>

        {/* Right side: controls row */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Status drawer */}
          {accountId ? (
            <StatusDrawer
              feed={
                <PlannerActivityFeed
                  accountId={accountId}
                  initialEvents={initialEvents}
                />
              }
            />
          ) : null}

          {/* Image toggle chip — only relevant in calendar view */}
          {view !== 'list' && (
            <ToggleChip
              active={showImages}
              onClick={handleImageToggle}
              icon={Image}
              className="max-md:min-h-11"
            >
              Images
            </ToggleChip>
          )}

          {/* Calendar / Agenda segmented control */}
          <Segmented
            options={VIEW_OPTIONS}
            value={view}
            onChange={handleViewChange}
            className="max-md:[&_button]:min-h-11"
          />

          <Button variant="ghost" size="sm" className="max-md:min-h-11" asChild>
            <Link href="/planner/drafts">Drafts</Link>
          </Button>
          <Button variant="ghost" size="sm" className="max-md:min-h-11" asChild>
            <Link href="/planner/trash">Trash</Link>
          </Button>

          {/* Today button */}
          <Button variant="secondary" size="sm" className="max-md:min-h-11" type="button" onClick={handleTodayClick}>
            Today
          </Button>

          {/* New post button */}
          <Button variant="primary" size="sm" className="max-md:min-h-11" asChild>
            <Link href="/create">
              <Plus className="h-3.5 w-3.5 shrink-0" />
              New post
            </Link>
          </Button>
        </div>
      </header>

      {/* ── Calendar container ── */}
      <div
        className="flex-1 overflow-hidden"
        style={{
          backgroundColor: 'var(--c-card)',
          border: '1px solid var(--c-line)',
          borderRadius: 18,
          padding: 16,
          boxShadow: 'var(--sh-sm)',
        }}
      >
        {isLoadingMonth && (
          <p role="status" className="pb-2 text-sm" style={{ color: 'var(--c-ink-3)' }}>
            Loading posts…
          </p>
        )}
        {view === 'cal' ? (
          <PlannerCalendar
            items={items}
            googleItems={googleItems}
            month={displayedMonth}
            showImages={showImages}
            initialStatus={initialStatus}
            onMonthChange={handleMonthChange}
            filters={filters}
            onFiltersChange={handleFiltersChange}
          />
        ) : (
          <PlannerAgenda
            items={items}
            googleItems={googleItems}
            month={displayedMonth}
            onMonthChange={handleMonthChange}
            filters={filters}
            onFiltersChange={handleFiltersChange}
          />
        )}
      </div>

    </>
  );
}
