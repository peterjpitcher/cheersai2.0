'use client';

import { Bell } from 'lucide-react';
import Link from 'next/link';

import { formatBadgeCount } from '@/components/layout/format-badge-count';
import { cn } from '@/lib/utils';

interface NotificationBellProps {
  /** Unread notices; null when they could not be counted, undefined while counting. */
  count?: number | null;
}

/** The link to notifications in the top bar, with how many are unread. */
export function NotificationBell({ count }: NotificationBellProps) {
  const unread = count ?? 0;
  const badge = count === null ? '!' : unread > 0 ? formatBadgeCount(unread) : null;
  const label =
    count === null
      ? 'Notifications (could not count unread ones)'
      : unread > 0
        ? `Notifications (${unread} unread)`
        : 'Notifications';

  return (
    <Link
      href="/planner/notifications"
      className={cn(
        'relative flex h-11 w-11 items-center justify-center rounded-md sm:h-8 sm:w-8',
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none',
      )}
      style={{ border: '1px solid var(--c-line)', color: 'var(--c-ink-2)' }}
      aria-label={label}
      title={count === null ? label : undefined}
    >
      <Bell size={14} />
      {badge !== null && (
        <span
          className="absolute -right-1 -top-1 flex items-center justify-center rounded-full text-white"
          style={{
            minWidth: '14px',
            height: '14px',
            fontSize: '9px',
            lineHeight: 1,
            padding: '0 3px',
            background: 'var(--c-orange)',
          }}
        >
          {badge}
        </span>
      )}
    </Link>
  );
}
