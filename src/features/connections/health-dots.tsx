/**
 * Sidebar health dot indicators (per D-01 design requirement).
 * Shows three small coloured circles (one per platform) next to Connections.
 *
 * This is a client component that receives pre-fetched health summaries
 * from the server layout. The dots render inline next to nav text.
 */

'use client';

import type { ConnectionHealth, ConnectionHealthProvider, ConnectionHealthSummary } from '@/types/providers';
import { META_PLATFORMS } from '@/lib/platforms/registry';

const HEALTH_COLORS: Record<ConnectionHealth, string> = {
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  red: 'bg-red-500',
};

// Google ('gbp') only ever has a summary for a brand with the googlePosts switch.
// LinkedIn and Pinterest likewise, only for a brand with them switched on.
const PLATFORM_ORDER: ConnectionHealthProvider[] = [...META_PLATFORMS, 'linkedin', 'pinterest', 'gbp'];

const PLATFORM_NAMES: Record<ConnectionHealthProvider, string> = {
  facebook: 'facebook',
  instagram: 'instagram',
  gbp: 'Google',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
};

interface ConnectionHealthDotsProps {
  summaries: ConnectionHealthSummary[];
}

/**
 * Render small coloured dots indicating per-platform connection health.
 * Shows nothing if no summaries are available.
 */
export function ConnectionHealthDots({ summaries }: ConnectionHealthDotsProps): React.ReactElement | null {
  if (!summaries.length) return null;

  const healthByPlatform = new Map(summaries.map(s => [s.provider, s.health]));

  return (
    <span className="inline-flex items-center gap-1 ml-2" aria-label="Connection health status">
      {PLATFORM_ORDER.map(platform => {
        const health = healthByPlatform.get(platform);
        if (!health) return null;
        return (
          <span
            key={platform}
            className={`inline-block h-2 w-2 rounded-full ${HEALTH_COLORS[health]}`}
            title={`${PLATFORM_NAMES[platform]}: ${health}`}
            aria-label={`${PLATFORM_NAMES[platform]} connection ${health}`}
          />
        );
      })}
    </span>
  );
}
