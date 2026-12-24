/**
 * Login toast for unhealthy connections (per D-03 design requirement).
 * Shows a warning toast once per session when any connection is amber or red.
 * Uses the project's custom ToastProvider via useToast() hook.
 */

'use client';

import { useEffect } from 'react';

import { useToast } from '@/components/providers/toast-provider';
import { PLATFORM_LABELS } from '@/lib/platforms/registry';
import type { ConnectionHealthSummary } from '@/types/providers';

interface ConnectionHealthToastProps {
  summaries: ConnectionHealthSummary[];
}

/** Google's connection is not one of the post platforms, so it is named here. */
const PROVIDER_NAMES: Record<string, string> = { ...PLATFORM_LABELS, gbp: 'Google' };

const SESSION_KEY = 'cheersai_connection_toast_shown';

/**
 * Renders nothing visually. On mount, checks for unhealthy connections
 * and shows a warning toast once per browser session (via sessionStorage).
 */
export function ConnectionHealthToast({ summaries }: ConnectionHealthToastProps): null {
  const toast = useToast();

  useEffect(() => {
    // One-time per session (per D-03)
    if (typeof window === 'undefined') return;
    if (sessionStorage.getItem(SESSION_KEY)) return;

    const unhealthy = summaries.filter(s => s.health === 'amber' || s.health === 'red');
    if (!unhealthy.length) return;

    sessionStorage.setItem(SESSION_KEY, 'true');

    // Show toast for each unhealthy connection (max 3)
    unhealthy.slice(0, 3).forEach(conn => {
      const label = PROVIDER_NAMES[conn.provider] ?? conn.provider;
      const title = conn.health === 'red'
        ? `${label} needs reconnecting`
        : `Reconnect ${label} soon`;

      toast.push(title, {
        tone: 'error',
        description: conn.health === 'red'
          ? 'Posts to it will not go out until it is reconnected.'
          : 'Reconnect soon so posts keep going out.',
        durationMs: 8000,
        action: {
          label: 'Reconnect',
          onClick: () => { window.location.href = '/connections'; },
        },
      });
    });
  }, [summaries, toast]);

  return null;
}
