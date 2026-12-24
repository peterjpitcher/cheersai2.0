'use client';

import { useCallback, useMemo, useState, useTransition } from 'react';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Archive, Calendar, Check, Clock, Pencil, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MediaFrame, MediaFrameVideo, resolveMediaPlacement } from '@/components/media/media-frame';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { PlatformBadge } from '@/components/ui/platform-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import {
  archivePlannerFailure,
  deletePlannerContent,
  restorePlannerContent,
  updatePlannerContentBody,
  updatePlannerContentSchedule,
} from '@/app/(app)/planner/actions';
import { BannerOverlay } from '@/features/planner/banner-overlay';
import { PLATFORM_LABELS } from '@/lib/platforms/registry';
import { PlannerMediaSwapButton } from '@/features/planner/planner-media-swap-button';
import { useToast } from '@/components/providers/toast-provider';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useNowMinute } from '@/lib/hooks/use-now-minute';
import { extractCampaignTiming } from '@/lib/scheduling/campaign-timing';
import { getProximityLabel } from '@/lib/scheduling/proximity-label';
import type { PlannerContentDetail } from '@/lib/planner/data';
import { RetrySendButton } from '@/features/planner/planner-post-actions';
import { publishFailureText } from '@/lib/publishing/failure-messages';

interface PostDrawerProps {
  contentId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

async function fetchContentDetail(id: string): Promise<PlannerContentDetail | null> {
  const res = await fetch(`/api/content/${id}`);
  // Thrown, so the drawer says it failed instead of staying empty.
  if (!res.ok) throw new Error(`Post could not be loaded (${res.status})`);
  return (await res.json()) as PlannerContentDetail;
}

const EDITABLE_STATUSES = new Set(['draft', 'scheduled', 'queued', 'failed']);

const STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  queued: 'Queued',
  publishing: 'Publishing',
  posted: 'Published',
  published: 'Published',
  failed: 'Failed',
};

const STATUS_COLOURS: Record<string, { fg: string; bg: string }> = {
  draft: { fg: 'var(--status-draft-fg, #6b7280)', bg: 'var(--status-draft-bg, #f3f4f6)' },
  scheduled: { fg: 'var(--status-scheduled-fg, #2563eb)', bg: 'var(--status-scheduled-bg, #dbeafe)' },
  queued: { fg: 'var(--status-queued-fg, #7c3aed)', bg: 'var(--status-queued-bg, #ede9fe)' },
  publishing: { fg: 'var(--status-publishing-fg, #d97706)', bg: 'var(--status-publishing-bg, #fef3c7)' },
  posted: { fg: 'var(--status-published-fg, #059669)', bg: 'var(--status-published-bg, #d1fae5)' },
  published: { fg: 'var(--status-published-fg, #059669)', bg: 'var(--status-published-bg, #d1fae5)' },
  failed: { fg: 'var(--status-failed-fg, #dc2626)', bg: 'var(--status-failed-bg, #fee2e2)' },
};

function platformName(platform: string | null | undefined): string {
  return (platform && (PLATFORM_LABELS as Record<string, string>)[platform]) || 'the platform';
}

/** What deleting will do, which depends on whether the post has gone out. */
function deleteConsequence(status: string | undefined, platform: string | null | undefined): string {
  if (status === 'posted') {
    return `It stays on ${platformName(platform)}: deleting only hides it in CheersAI.`;
  }
  if (status === 'scheduled' || status === 'queued') {
    return 'It will not be published. It moves to Trash, where you can restore it.';
  }
  return 'It moves to Trash, where you can restore it.';
}

export function PostDrawer({
  contentId,
  open,
  onOpenChange,
}: PostDrawerProps): React.JSX.Element {
  const {
    data: content,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['content-detail', contentId],
    queryFn: () => fetchContentDetail(contentId!),
    enabled: open && contentId != null,
    staleTime: 30_000,
    // The drawer offers "Try again" straight away.
    retry: false,
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Post Details</SheetTitle>
          <SheetDescription>
            View and manage this scheduled content item.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          {isLoading && <DrawerSkeleton />}

          {error && (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="text-sm text-destructive">Failed to load content details.</p>
              <Button type="button" size="sm" variant="outline" className="max-md:min-h-11" onClick={() => void refetch()}>
                Try again
              </Button>
            </div>
          )}

          {content && !isLoading && (
            <DrawerContent
              content={content}
              contentId={contentId!}
              onDeleted={() => onOpenChange(false)}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function DrawerSkeleton(): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <Skeleton className="h-6 w-20 rounded-full" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <Skeleton className="h-4 w-48" />
      <Skeleton className="h-48 w-full rounded-lg" />
      <Skeleton className="h-20 w-full" />
    </div>
  );
}

function DrawerContent({
  content,
  contentId,
  onDeleted,
}: {
  content: PlannerContentDetail;
  contentId: string;
  onDeleted: () => void;
}): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();
  const canEdit = EDITABLE_STATUSES.has(content.status);
  const statusColours = STATUS_COLOURS[content.status] ?? STATUS_COLOURS.draft;
  const mediaPlacement = resolveMediaPlacement({ placement: content.placement });
  const nowMinute = useNowMinute();

  const bannerLabel = useMemo(() => {
    if (!content.bannerConfig.enabled) return null;
    if (!content.campaign?.campaignType || !content.campaign?.metadata) {
      return content.bannerLabel;
    }
    try {
      const timing = extractCampaignTiming({
        campaign_type: content.campaign.campaignType,
        metadata: content.campaign.metadata,
      });
      const referenceAt = content.scheduledFor
        ? DateTime.fromISO(content.scheduledFor, { zone: DEFAULT_TIMEZONE })
        : DateTime.fromJSDate(nowMinute).setZone(DEFAULT_TIMEZONE);
      return getProximityLabel({ referenceAt, campaignTiming: timing });
    } catch {
      return content.bannerLabel;
    }
  }, [content.bannerConfig.enabled, content.bannerLabel, content.campaign, content.scheduledFor, nowMinute]);

  const handleMediaUpdated = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
    router.refresh();
  }, [contentId, queryClient, router]);

  const handleDelete = useCallback(async () => {
    const confirmed = await confirm({
      title: 'Delete this post?',
      description: deleteConsequence(content?.status, content?.platform),
      confirmLabel: 'Delete',
    });
    if (!confirmed) return;
    startTransition(async () => {
      try {
        const result = await deletePlannerContent({ contentId });
        if ('error' in result) {
          toast.error('Could not delete post', { description: result.error });
          return;
        }
        queryClient.removeQueries({ queryKey: ['content-detail', contentId] });
        onDeleted();
        router.refresh();

        const handleUndo = () =>
          startTransition(async () => {
            try {
              const restored = await restorePlannerContent({ contentId });
              if (restored && 'error' in restored && restored.error) {
                toast.error('Could not restore post', { description: restored.error });
                return;
              }
              await queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
              router.refresh();
              toast.success('Post restored', { description: restored?.notice ?? 'The post is back in your planner.' });
            } catch {
              // A thrown server action reaches the browser as technical text: never show it.
              const msg = 'Please try again.';
              toast.error('Could not restore post', { description: msg });
            }
          });

        toast.success('Post moved to trash', {
          description: result.posted
            ? `It stays on ${platformName(content?.platform)}. Undo within 10 seconds, or restore it later from Trash in the planner.`
            : 'Undo within 10 seconds, or restore it later from Trash in the planner.',
          durationMs: 10_000,
          action: {
            label: 'Undo',
            onClick: handleUndo,
          },
        });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const msg = 'Please try again.';
        toast.error('Could not delete post', { description: msg });
      }
    });
  }, [confirm, content, contentId, onDeleted, queryClient, router, toast]);

  const handleArchiveFailure = useCallback(() => {
    startTransition(async () => {
      try {
        const result = await archivePlannerFailure({ contentId });
        if ('error' in result && typeof result.error === 'string') {
          toast.error('Could not archive failure', { description: result.error });
          return;
        }
        queryClient.removeQueries({ queryKey: ['content-detail', contentId] });
        onDeleted();
        router.refresh();
        toast.success('Failure archived', {
          description: 'The post has been removed from active failed posts.',
        });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const msg = 'Please try again.';
        toast.error('Could not archive failure', { description: msg });
      }
    });
  }, [contentId, onDeleted, queryClient, router, toast]);

  return (
    <div className="space-y-5">
      {/* Status + Platform */}
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-sm font-medium"
          style={{ color: statusColours.fg, backgroundColor: statusColours.bg }}
        >
          <span
            className="inline-block size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: statusColours.fg }}
            aria-hidden="true"
          />
          {STATUS_LABELS[content.status] ?? content.status}
        </span>
        <PlatformBadge platform={content.platform} showLabel />
        {content.placement === 'story' && (
          <span className="rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
            Story
          </span>
        )}
      </div>

      {/* Campaign name */}
      {content.campaign?.name && (
        <div className="space-y-1">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Campaign
          </h4>
          <p className="text-sm text-foreground">{content.campaign.name}</p>
        </div>
      )}

      {/* Schedule — inline editable */}
      <InlineScheduleEditor
        contentId={contentId}
        scheduledFor={content.scheduledFor}
        canEdit={canEdit}
      />

      {/* Media images — full width */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Media ({content.media.length})
          </h4>
          {canEdit ? (
            <PlannerMediaSwapButton
              contentId={contentId}
              initialMedia={content.media.map((media) => ({
                id: media.id,
                mediaType: media.mediaType,
                fileName: media.fileName,
              }))}
              placement={content.placement}
              platform={content.platform}
              buttonLabel={content.media.length > 0 ? 'Edit' : 'Add'}
              ariaLabel={content.media.length > 0 ? 'Edit media' : 'Add media'}
              buttonVariant="ghost"
              buttonSize="sm"
              className="h-auto px-1 py-0 text-xs text-primary hover:underline"
              title={content.campaign?.name ?? 'Planned post'}
              onUpdated={handleMediaUpdated}
            />
          ) : null}
        </div>
        {content.media.length > 0 ? (
          <div className="space-y-2">
            {content.media.map((m) => (
              m.mediaType === 'image' ? (
                <MediaFrame
                  key={m.id}
                  placement={mediaPlacement}
                  size="full"
                >
                  <BannerOverlay
                    mediaUrl={m.url}
                    config={content.bannerConfig}
                    label={bannerLabel}
                    storyPrompt={content.storyPrompt}
                    className="h-full w-full"
                  />
                </MediaFrame>
              ) : (
                <MediaFrameVideo
                  key={m.id}
                  src={m.url}
                  placement={content.placement}
                  size="full"
                  controls
                />
              )
            ))}
          </div>
        ) : (
          <p className="text-sm italic text-muted-foreground">No media attached.</p>
        )}
      </div>

      {/* Body copy — inline editable */}
      <InlineCopyEditor
        contentId={contentId}
        initialBody={content.body}
        canEdit={canEdit && content.placement !== 'story'}
        isStory={content.placement === 'story'}
      />

      {/* Error info for failed posts */}
      {(content.status === 'failed' || content.sendState === 'uncertain' || content.sendState === 'held') && content.lastError && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-destructive">
            <AlertTriangle className="mb-0.5 mr-1 inline size-3.5" aria-hidden />
            Error
          </h4>
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
            {/* Plain words; Meta's own text stays in the database (tasks/SPEC-plain-publish-failures.md). */}
            <p className="text-sm text-destructive">
              {publishFailureText({
                error: content.lastError,
                platform: content.platform,
                placement: content.placement,
              })}
            </p>
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-border pt-4">
        {content.sendState === 'failed' || content.sendState === 'uncertain' ? (
          <RetrySendButton contentId={contentId} unconfirmed={content.sendState === 'uncertain'} platform={content.platform} />
        ) : null}
        {content.status === 'failed' ? (
          <button
            type="button"
            onClick={handleArchiveFailure}
            disabled={isPending}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-border px-3 py-2 text-sm font-medium text-foreground transition hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Archive className="size-4" aria-hidden />
            {isPending ? 'Archiving...' : 'Archive failure'}
          </button>
        ) : null}
        <button
          type="button"
          onClick={handleDelete}
          disabled={isPending}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-destructive/30 px-3 py-2 text-sm font-medium text-destructive transition hover:bg-destructive/5 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Trash2 className="size-4" aria-hidden />
          {isPending ? 'Deleting…' : 'Delete post'}
        </button>
      </div>
      {confirmDialog}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Inline Schedule Editor                                            */
/* ------------------------------------------------------------------ */

function InlineScheduleEditor({
  contentId,
  scheduledFor,
  canEdit,
}: {
  contentId: string;
  scheduledFor: string | null;
  canEdit: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [isPending, startTransition] = useTransition();

  const scheduledDt = scheduledFor
    ? DateTime.fromISO(scheduledFor, { zone: DEFAULT_TIMEZONE })
    : null;

  const [date, setDate] = useState(scheduledDt?.toISODate() ?? '');
  const [time, setTime] = useState(scheduledDt?.toFormat('HH:mm') ?? '');

  const minDate = DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate() ?? '';

  const handleSave = useCallback(() => {
    if (!date || !time) return;
    startTransition(async () => {
      try {
        const result = await updatePlannerContentSchedule({ contentId, date, time });
        if ('error' in result && typeof result.error === 'string') {
          toast.error('Could not update', { description: result.error });
          return;
        }
        // The saved time may differ from the one typed: a taken minute moves it on.
        let movedTo: string | null = null;
        if ('scheduledFor' in result) {
          const saved = DateTime.fromISO(result.scheduledFor, { zone: 'utc' }).setZone(result.timezone);
          if (saved.toFormat('HH:mm') !== time) movedTo = `Scheduled for ${saved.toFormat("cccc d LLLL yyyy 'at' HH:mm")}.`;
          setDate(saved.toISODate() ?? date);
          setTime(saved.toFormat('HH:mm'));
        }
        if (movedTo) {
          toast.info('Moved to the next free time', { description: movedTo, durationMs: 9000 });
        }
        // Warn but do not block: the reschedule has already been saved. The
        // copy is frozen at generation while the image label is recomputed at
        // publish, so a move can leave the two contradicting each other.
        if ('warning' in result && typeof result.warning === 'string' && result.warning) {
          toast.info('Schedule updated, but check the copy', { description: result.warning, durationMs: 9000 });
        } else if ('awaitingApproval' in result && result.awaitingApproval) {
          // A draft only moves; nothing goes out until it is approved.
          toast.success('Draft moved', { description: 'It goes out at the new time once you approve it.' });
        } else if (!movedTo) {
          toast.success('Schedule updated');
        }
        setEditing(false);
        queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
        router.refresh();
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const msg = 'Please try again.';
        toast.error('Could not update', { description: msg });
      }
    });
  }, [contentId, date, time, toast, queryClient, router]);

  const handleCancel = () => {
    setDate(scheduledDt?.toISODate() ?? '');
    setTime(scheduledDt?.toFormat('HH:mm') ?? '');
    setEditing(false);
  };

  if (!scheduledDt?.isValid && !editing) return <></>;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Scheduled
        </h4>
        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs text-primary hover:underline"
          >
            <Pencil className="mr-0.5 inline size-3" aria-hidden />
            Edit
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input
              type="date"
              value={date}
              min={minDate}
              onChange={(e) => setDate(e.target.value)}
              disabled={isPending}
              className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            />
            <input
              type="time"
              value={time}
              step={60}
              onChange={(e) => setTime(e.target.value)}
              disabled={isPending}
              className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            />
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={handleSave}
              disabled={isPending || !date || !time}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              <Check className="size-3" aria-hidden />
              {isPending ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={isPending}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" aria-hidden />
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 text-sm text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="size-3.5 text-muted-foreground" aria-hidden />
            {scheduledDt!.toFormat('cccc d LLLL yyyy')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock className="size-3.5 text-muted-foreground" aria-hidden />
            {scheduledDt!.toFormat('HH:mm')}
          </span>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Inline Copy Editor                                                */
/* ------------------------------------------------------------------ */

function InlineCopyEditor({
  contentId,
  initialBody,
  canEdit,
  isStory,
}: {
  contentId: string;
  initialBody: string;
  canEdit: boolean;
  isStory: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(initialBody);
  const [isPending, startTransition] = useTransition();

  const handleSave = useCallback(() => {
    const trimmed = body.trim();
    if (!trimmed) return;
    startTransition(async () => {
      try {
        const result = await updatePlannerContentBody({ contentId, body: trimmed });
        if ('error' in result && result.error) {
          toast.error('Save failed', { description: result.error });
          return;
        }
        toast.success('Copy updated');
        setEditing(false);
        queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
        router.refresh();
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const msg = 'Please try again.';
        toast.error('Save failed', { description: msg });
      }
    });
  }, [contentId, body, toast, queryClient, router]);

  const handleCancel = useCallback(() => {
    setBody(initialBody);
    setEditing(false);
  }, [initialBody]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Copy
        </h4>
        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs text-primary hover:underline"
          >
            <Pencil className="mr-0.5 inline size-3" aria-hidden />
            Edit
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={6}
            disabled={isPending}
            className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-50"
          />
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">
              {body.length.toLocaleString('en-GB')} characters
            </span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={handleSave}
                disabled={isPending || !body.trim()}
                className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                <Check className="size-3" aria-hidden />
                {isPending ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                onClick={handleCancel}
                disabled={isPending}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" aria-hidden />
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {initialBody ? (
            <div className="rounded-lg border border-border bg-muted/30 p-3">
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                {initialBody}
              </p>
            </div>
          ) : (
            <p className="text-sm italic text-muted-foreground">
              {isStory ? 'Stories publish without captions.' : 'No copy yet.'}
              {canEdit && !isStory && (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="ml-1 text-primary hover:underline"
                >
                  Add copy
                </button>
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}
