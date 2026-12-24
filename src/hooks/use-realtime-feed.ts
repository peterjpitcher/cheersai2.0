'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';

import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import type { FeedEvent, NotificationRow } from '@/types/notifications';

const MAX_FEED_ITEMS = 50;
type BrowserSupabaseClient = ReturnType<typeof createBrowserSupabaseClient>;
type RealtimeChannel = ReturnType<BrowserSupabaseClient['channel']>;

// ---------------------------------------------------------------------------
// Helpers: map Realtime payloads to FeedEvent
// ---------------------------------------------------------------------------

function mapNotificationRow(row: NotificationRow): FeedEvent | null {
  if (!row) return null;

  return {
    id: row.id,
    type: (row.category as FeedEvent['type']) ?? 'connection_change',
    platform: null,
    message: row.message ?? row.title,
    timestamp: row.created_at,
    category: row.category,
    metadata: row.metadata,
    resourceId: row.resource_id,
    readAt: row.read_at,
  };
}

function logRealtimeUnavailable(error: unknown): void {
  if (process.env.NODE_ENV === 'test') return;
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[realtime] Supabase realtime disabled: ${message}`);
}

function subscribeSafely(channel: RealtimeChannel): RealtimeChannel | null {
  try {
    return channel.subscribe();
  } catch (error) {
    logRealtimeUnavailable(error);
    return null;
  }
}

function removeChannelSafely(
  supabase: BrowserSupabaseClient,
  channel: RealtimeChannel | null,
): void {
  if (!channel) return;
  void supabase.removeChannel(channel).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Hook: useRealtimeFeed
// ---------------------------------------------------------------------------

/** Calls `onRow` for each notification stored or updated for the account. */
function useNotificationChanges(accountId: string, channelName: string, onRow: (row: NotificationRow) => void): void {
  const handler = useRef(onRow);
  useEffect(() => {
    handler.current = onRow;
  });

  useEffect(() => {
    const supabase = createBrowserSupabaseClient();
    const channel = supabase.channel(`${channelName}:${accountId}`);
    for (const event of ['INSERT', 'UPDATE'] as const) {
      channel.on<NotificationRow>(
        'postgres_changes',
        { event: event as 'INSERT', schema: 'public', table: 'notifications', filter: `account_id=eq.${accountId}` },
        (payload: RealtimePostgresChangesPayload<NotificationRow>) => {
          const row = payload.new as NotificationRow | undefined;
          if (row?.id) handler.current(row);
        },
      );
    }

    const subscribedChannel = subscribeSafely(channel);

    return () => {
      removeChannelSafely(supabase, subscribedChannel ?? channel);
    };
  }, [accountId, channelName]);
}

/**
 * The activity feed: the server's list, kept up to date from the notifications
 * table. `remove` takes an item off at once.
 */
export function useRealtimeFeed(
  accountId: string,
  initialEvents: FeedEvent[],
): { events: FeedEvent[]; remove: (id: string) => void } {
  const [events, setEvents] = useState<FeedEvent[]>(initialEvents);
  const [seen, setSeen] = useState(() => JSON.stringify(initialEvents));
  // A fresh list from the server replaces what is held.
  const incoming = JSON.stringify(initialEvents);
  if (incoming !== seen) {
    setSeen(incoming);
    setEvents(initialEvents);
  }

  useNotificationChanges(accountId, 'activity-feed', (row) => {
    setEvents((prev) => {
      const without = prev.filter((item) => item.id !== row.id);
      const event = mapNotificationRow(row);
      return event && !row.dismissed_at ? [event, ...without].slice(0, MAX_FEED_ITEMS) : without;
    });
  });

  const remove = useCallback((id: string) => setEvents((prev) => prev.filter((item) => item.id !== id)), []);
  return { events, remove };
}

/** Runs `onChange` when anything is stored or updated in the account's notifications. */
export function useNotificationRefresh(accountId: string, onChange: () => void): void {
  useNotificationChanges(accountId, 'notification-refresh', onChange);
}
