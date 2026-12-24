'use client';

import { useCallback, useMemo, useState } from 'react';
import type { CreatablePlatform } from '@/lib/platforms/registry';
import { useAuth } from '@/components/providers/auth-provider';
import { PLATFORM_LABELS, creatablePlatformsForBrand } from '@/lib/platforms/registry';
import { ToggleChip } from '@/components/ui/toggle-chip';
import { STATUS_FILTER_OPTIONS, type PlannerStatusFilterValue } from '@/features/planner/status-filter-options';

/** Chip colour per platform the filter can offer. */
const PLATFORM_TONES: Record<CreatablePlatform, 'fb' | 'ig' | 'li' | 'pin'> = {
  facebook: 'fb',
  instagram: 'ig',
  linkedin: 'li',
  pinterest: 'pin',
};

interface StatusFiltersProps {
  onStatusChange?: (statuses: PlannerStatusFilterValue[]) => void;
  onPlatformChange?: (platforms: CreatablePlatform[]) => void;
  initialStatuses?: PlannerStatusFilterValue[];
  initialPlatforms?: CreatablePlatform[];
  /** Given when the caller holds the choice, so it survives a change of view. */
  statuses?: PlannerStatusFilterValue[];
  platforms?: CreatablePlatform[];
}

/**
 * Horizontal filter bar for the planner calendar.
 * Provides status toggles (Draft, Scheduled, Posted, Failed)
 * and platform toggles (those the brand may use) using ToggleChip components.
 */
export function StatusFilters({
  onStatusChange,
  onPlatformChange,
  initialStatuses = [],
  initialPlatforms = [],
  statuses,
  platforms,
}: StatusFiltersProps): React.JSX.Element {
  const platformOptions = creatablePlatformsForBrand(useAuth()?.features);
  const [ownStatuses, setActiveStatuses] = useState<Set<PlannerStatusFilterValue>>(
    new Set(initialStatuses),
  );
  const [ownPlatforms, setActivePlatforms] = useState<Set<CreatablePlatform>>(
    new Set(initialPlatforms),
  );
  const activeStatuses = useMemo(() => (statuses ? new Set(statuses) : ownStatuses), [statuses, ownStatuses]);
  const activePlatforms = useMemo(() => (platforms ? new Set(platforms) : ownPlatforms), [platforms, ownPlatforms]);

  const toggleStatus = useCallback(
    (status: PlannerStatusFilterValue) => {
      const next = new Set(activeStatuses);
      if (next.has(status)) {
        next.delete(status);
      } else {
        next.add(status);
      }
      setActiveStatuses(next);
      onStatusChange?.(Array.from(next));
    },
    [activeStatuses, onStatusChange],
  );

  const togglePlatform = useCallback(
    (platform: CreatablePlatform) => {
      const next = new Set(activePlatforms);
      if (next.has(platform)) {
        next.delete(platform);
      } else {
        next.add(platform);
      }
      setActivePlatforms(next);
      onPlatformChange?.(Array.from(next));
    },
    [activePlatforms, onPlatformChange],
  );

  return (
    <div className="flex flex-wrap items-center gap-3">
      {/* Status toggles */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="eyebrow">
          Status:
        </span>
        {STATUS_FILTER_OPTIONS.map(({ value, label }) => (
          <ToggleChip
            key={value}
            active={activeStatuses.has(value)}
            onClick={() => toggleStatus(value)}
            className="max-md:min-h-11"
          >
            {label}
          </ToggleChip>
        ))}
      </div>

      {/* Separator */}
      <div
        className="hidden h-5 sm:block"
        style={{ width: 1, backgroundColor: 'var(--c-line)' }}
      />

      {/* Platform toggles */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="eyebrow">
          Platform:
        </span>
        {platformOptions.map((value) => (
          <ToggleChip
            key={value}
            active={activePlatforms.has(value)}
            onClick={() => togglePlatform(value)}
            tone={PLATFORM_TONES[value]}
            className="max-md:min-h-11"
          >
            {PLATFORM_LABELS[value]}
          </ToggleChip>
        ))}
      </div>
    </div>
  );
}
