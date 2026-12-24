'use client';

import Image from 'next/image';
import { DateTime } from 'luxon';
import { AlertTriangle, ChevronRight, ImageIcon } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';
import { PlatformDot } from '@/components/ui/platform-dot';
import { Status } from '@/components/ui/status';
import { toDesignStatus, type CalendarDisplayItem } from '@/features/planner/calendar-cell';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { getDisplayTitle, getPostPlatforms } from '@/lib/content/display-helpers';
import { isGoogleTile, type ChannelKey } from '@/lib/google-posts/tile';
import { cn } from '@/lib/utils';

const CHANNEL_NAMES: Record<ChannelKey, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
  google: 'Google',
};

export interface PostRowProps {
  item: CalendarDisplayItem;
  showImage?: boolean;
  onOpen: (id: string) => void;
}

/** One post as a list row: the agenda, and the calendar on a phone. */
export function PostRow({ item, showImage = true, onOpen }: PostRowProps): React.JSX.Element {
  const recurring = 'sourceId' in item;
  const id = recurring ? item.sourceId : item.id;
  const title = recurring ? (item.title ?? 'Untitled') : getDisplayTitle(item);
  const caption = recurring ? null : (item.preview ?? null);
  const channels: ChannelKey[] = isGoogleTile(item) ? ['google'] : getPostPlatforms(item);
  const time = item.scheduledAt
    ? DateTime.fromJSDate(new Date(item.scheduledAt), { zone: DEFAULT_TIMEZONE }).toFormat('HH:mm')
    : '--:--';
  const failed = item.status === 'failed';

  return (
    <button
      type="button"
      data-testid="post-row"
      onClick={() => onOpen(id)}
      className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[14px] p-3 text-left transition hover:opacity-90 focus:outline-none focus-visible:ring-1 sm:px-5"
      style={{
        backgroundColor: 'var(--c-card)',
        border: `1px solid ${failed ? 'var(--c-claret)' : 'var(--c-line)'}`,
      }}
    >
      <span className="w-11 shrink-0 text-[13px] font-medium" style={{ color: 'var(--c-ink-3)' }}>
        {time}
      </span>
      {showImage && (
        <span
          className="relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md"
          style={{ backgroundColor: 'var(--c-paper-2)' }}
        >
          {item.thumbnailUrl ? (
            <Image src={item.thumbnailUrl} alt="" fill sizes="56px" className="object-contain" />
          ) : (
            <ImageIcon className="size-4" style={{ color: 'var(--c-ink-3)' }} aria-hidden="true" />
          )}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium" style={{ color: 'var(--c-ink)' }}>
          {title}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          {channels.map((channel) => (
            <span key={channel} className="inline-flex items-center gap-1 text-[12px]" style={{ color: 'var(--c-ink-2)' }}>
              <PlatformDot platform={channel} size={18} />
              {CHANNEL_NAMES[channel]}
              {item.placement === 'story' ? ' story' : ''}
            </span>
          ))}
          <Status status={toDesignStatus(item.status)} size="sm" />
        </span>
        {caption && caption !== title && (
          <span className="mt-0.5 hidden truncate text-[13px] sm:block" style={{ color: 'var(--c-ink-2)' }}>
            {caption}
          </span>
        )}
      </span>
      {failed && (
        <span role="img" aria-label="Failed to send" className="shrink-0" style={{ color: 'var(--c-claret)' }}>
          <AlertTriangle className="size-5" aria-hidden="true" />
        </span>
      )}
      <span className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'hidden sm:inline-flex')}>
        Open
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </span>
    </button>
  );
}
