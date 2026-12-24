'use client';

/**
 * Month buttons and filters, shared by the calendar and the agenda so neither
 * view loses them.
 */

import { startTransition, useCallback, useState } from 'react';
import type { DateTime } from 'luxon';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { StatusFilters } from '@/features/planner/status-filters';
import type { PlannerStatusFilterValue } from '@/features/planner/status-filter-options';
import type { CreatablePlatform } from '@/lib/platforms/registry';

export interface PlannerFilters {
  statuses: PlannerStatusFilterValue[];
  platforms: CreatablePlatform[];
}

/** The caller's choice when it holds one, otherwise this view's own. */
export function usePlannerFilters(
  initial: PlannerFilters,
  value?: PlannerFilters,
  onChange?: (filters: PlannerFilters) => void,
): [PlannerFilters, (filters: PlannerFilters) => void] {
  const [own, setOwn] = useState(initial);
  const set = useCallback(
    (next: PlannerFilters) => {
      // Re-renders the whole grid, so it must not hold up the tap.
      startTransition(() => {
        setOwn(next);
        onChange?.(next);
      });
    },
    [onChange],
  );
  return [value ?? own, set];
}

interface PlannerToolbarProps {
  monthStart: DateTime;
  onMonthChange?: (month: string) => void;
  filters: PlannerFilters;
  onFiltersChange: (filters: PlannerFilters) => void;
}

export function PlannerToolbar({ monthStart, onMonthChange, filters, onFiltersChange }: PlannerToolbarProps): React.JSX.Element {
  const previous = monthStart.minus({ months: 1 });
  const next = monthStart.plus({ months: 1 });

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="max-md:min-h-11"
          type="button"
          aria-label={`Previous month, ${previous.toFormat('LLLL yyyy')}`}
          onClick={() => onMonthChange?.(previous.toFormat('yyyy-MM'))}
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
          Previous
        </Button>
        <span
          className="min-w-[9rem] text-center text-sm font-semibold"
          style={{ color: 'var(--c-ink)' }}
          aria-live="polite"
        >
          {monthStart.toFormat('LLLL yyyy')}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="max-md:min-h-11"
          type="button"
          aria-label={`Next month, ${next.toFormat('LLLL yyyy')}`}
          onClick={() => onMonthChange?.(next.toFormat('yyyy-MM'))}
        >
          Next
          <ChevronRight className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <StatusFilters
        statuses={filters.statuses}
        platforms={filters.platforms}
        onStatusChange={(statuses) => onFiltersChange({ ...filters, statuses })}
        onPlatformChange={(platforms) => onFiltersChange({ ...filters, platforms })}
      />
    </div>
  );
}
