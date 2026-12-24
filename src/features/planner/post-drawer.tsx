'use client';

import { useCallback, useRef, useTransition } from 'react';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Archive, ExternalLink, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { PlatformBadge } from '@/components/ui/platform-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Status } from '@/components/ui/status';
import {
  archivePlannerFailure,
  deletePlannerContent,
  restorePlannerContent,
} from '@/app/(app)/planner/actions';
import { PLATFORM_LABELS } from '@/lib/platforms/registry';
import { useAuth } from '@/components/providers/auth-provider';
import { useToast } from '@/components/providers/toast-provider';
import { useConfirm } from '@/components/ui/confirm-dialog';
import type { PlannerContentDetail } from '@/lib/planner/data';
import { toDisplayStatus } from '@/lib/planner/status';
import { PostPanel } from '@/features/planner/post-panel';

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
    // A post may have been sent since it was last read, so opening asks again.
    staleTime: 0,
    // The drawer offers "Try again" straight away.
    retry: false,
  });

  // Closing throws the drawer's contents away, typed caption included.
  const dirtyRef = useRef(false);
  const handleDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);
  const { confirm, confirmDialog } = useConfirm();

  const close = useCallback(() => {
    dirtyRef.current = false;
    onOpenChange(false);
  }, [onOpenChange]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next || !dirtyRef.current) {
        onOpenChange(next);
        return;
      }
      void confirm({
        title: 'Leave without saving?',
        description: 'Your changes to the caption are not saved.',
        confirmLabel: 'Leave',
      }).then((leave) => {
        if (leave) close();
      });
    },
    [close, confirm, onOpenChange],
  );

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto pb-24 sm:max-w-md">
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
              key={contentId}
              content={content}
              contentId={contentId!}
              onDeleted={close}
              onDirtyChange={handleDirtyChange}
            />
          )}
        </div>
        {confirmDialog}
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
  onDirtyChange,
}: {
  content: PlannerContentDetail;
  contentId: string;
  onDeleted: () => void;
  onDirtyChange: (dirty: boolean) => void;
}): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const brandName = useAuth()?.businessName;
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const handleChanged = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
  }, [contentId, queryClient]);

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
          router.refresh();
          return;
        }
        queryClient.removeQueries({ queryKey: ['content-detail', contentId] });
        onDeleted();

        const handleUndo = () =>
          startTransition(async () => {
            try {
              const restored = await restorePlannerContent({ contentId });
              if (restored && 'error' in restored && restored.error) {
                toast.error('Could not restore post', { description: restored.error });
                router.refresh();
                return;
              }
              await queryClient.invalidateQueries({ queryKey: ['content-detail', contentId] });
              toast.success('Post restored', { description: restored?.notice ?? 'The post is back in your planner.' });
            } catch {
              // A thrown server action reaches the browser as technical text: never show it.
              const msg = 'Please try again.';
              toast.error('Could not restore post', { description: msg });
              router.refresh();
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
        router.refresh();
      }
    });
  }, [confirm, content, contentId, onDeleted, queryClient, router, toast]);

  const handleArchiveFailure = useCallback(() => {
    startTransition(async () => {
      try {
        const result = await archivePlannerFailure({ contentId });
        if ('error' in result && typeof result.error === 'string') {
          toast.error('Could not archive failure', { description: result.error });
          router.refresh();
          return;
        }
        queryClient.removeQueries({ queryKey: ['content-detail', contentId] });
        onDeleted();
        toast.success('Failure archived', {
          description: 'The post has been removed from active failed posts.',
        });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const msg = 'Please try again.';
        toast.error('Could not archive failure', { description: msg });
        router.refresh();
      }
    });
  }, [contentId, onDeleted, queryClient, router, toast]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Status status={toDisplayStatus(content.status, content.holdState)} />
        <PlatformBadge platform={content.platform} showLabel />
        {content.placement === 'story' && (
          <span className="rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
            Story
          </span>
        )}
        <Button variant="secondary" size="sm" className="ml-auto max-md:min-h-11" asChild>
          <Link href={`/planner/${contentId}`}>
            <ExternalLink className="size-3.5" aria-hidden />
            Open full page
          </Link>
        </Button>
      </div>

      {content.campaign?.name && (
        <div className="space-y-1">
          <h4 className="eyebrow text-[var(--c-ink-3)]">Campaign</h4>
          <p className="text-sm text-foreground">{content.campaign.name}</p>
        </div>
      )}

      <PostPanel
        detail={content}
        variant="drawer"
        brandName={brandName}
        onChanged={handleChanged}
        onDirtyChange={onDirtyChange}
      >
        {content.status === 'failed' ? (
          <Button type="button" variant="secondary" size="md" className="min-h-11 w-full" icon={Archive} onClick={handleArchiveFailure} disabled={isPending}>
            {isPending ? 'Archiving...' : 'Archive failure'}
          </Button>
        ) : null}
        <Button type="button" variant="danger" size="md" className="min-h-11 w-full" icon={Trash2} onClick={handleDelete} disabled={isPending}>
          {isPending ? 'Deleting…' : 'Delete post'}
        </Button>
      </PostPanel>
      {confirmDialog}
    </div>
  );
}
