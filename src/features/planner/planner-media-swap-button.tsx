"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type Dispatch, type SetStateAction } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Pencil, X } from "lucide-react";
import { useRouter } from "next/navigation";

import { loadPlannerMediaLibrary } from "@/app/(app)/planner/actions";
import { Button, type ButtonProps } from "@/components/ui/button";
import { PlannerContentMediaEditor } from "@/features/planner/content-media-editor";
import type { MediaAssetSummary } from "@/lib/library/data";
import type { PlannerContentDetail } from "@/lib/planner/data";

type PlannerEditorMedia = Array<{
  id: string;
  mediaType: "image" | "video";
  fileName: string | null;
}>;

interface PlannerMediaSwapButtonProps {
  contentId: string;
  initialMedia: PlannerEditorMedia;
  placement: PlannerContentDetail["placement"];
  platform?: string | null;
  disabled?: boolean;
  buttonLabel?: string;
  ariaLabel?: string;
  buttonVariant?: ButtonProps["variant"];
  buttonSize?: ButtonProps["size"];
  className?: string;
  title?: string | null;
  initialMediaLibrary?: MediaAssetSummary[];
  onUpdated?: (contentId: string) => void | Promise<void>;
  /** Called when a save is turned down, so the post can be read again. */
  onRefused?: () => void;
}

export function PlannerMediaSwapButton({
  contentId,
  initialMedia,
  placement,
  platform,
  disabled = false,
  buttonLabel = "Edit",
  ariaLabel,
  buttonVariant = "ghost",
  buttonSize = "sm",
  className,
  title,
  initialMediaLibrary,
  onUpdated,
  onRefused,
}: PlannerMediaSwapButtonProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [library, setLibrary] = useState<MediaAssetSummary[] | null>(initialMediaLibrary ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadPending, startLoadTransition] = useTransition();
  const attachedAssetIds = useMemo(() => initialMedia.map((media) => media.id), [initialMedia]);

  useEffect(() => {
    if (initialMediaLibrary) {
      setLibrary(initialMediaLibrary);
    }
  }, [initialMediaLibrary]);

  const loadLibrary = useCallback(() => {
    const hasAttachedAssets =
      attachedAssetIds.length === 0 || attachedAssetIds.every((assetId) => library?.some((asset) => asset.id === assetId));
    if ((library && hasAttachedAssets) || isLoading) return;
    setIsLoading(true);
    setLoadError(null);
    startLoadTransition(async () => {
      try {
        const assets = await loadPlannerMediaLibrary({ includeAssetIds: attachedAssetIds });
        setLibrary(assets);
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "We could not load your media library. Please try again.";
        setLoadError(message);
      } finally {
        setIsLoading(false);
      }
    });
  }, [attachedAssetIds, isLoading, library]);

  const openEditor = () => {
    setIsOpen(true);
    loadLibrary();
  };

  const handleLibraryUpdate: Dispatch<SetStateAction<MediaAssetSummary[]>> = useCallback((updater) => {
    setLibrary((current) => {
      const existing = current ?? [];
      return typeof updater === "function" ? (updater as (value: MediaAssetSummary[]) => MediaAssetSummary[])(existing) : updater;
    });
  }, []);

  const handleUpdated = useCallback(
    (updatedContentId: string) => {
      setIsOpen(false);
      const result = onUpdated?.(updatedContentId);
      if (!onUpdated) {
        router.refresh();
      } else if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch((error) => {
          console.error("[planner] media refresh failed", error);
        });
      }
    },
    [onUpdated, router],
  );

  const modalTitle = title ?? "Planned post";

  return (
    <>
      <Button
        type="button"
        variant={buttonVariant}
        size={buttonSize}
        onClick={openEditor}
        disabled={disabled || isLoading || isLoadPending}
        className={className}
        icon={Pencil}
        aria-label={ariaLabel ?? buttonLabel}
      >
        {buttonLabel}
      </Button>

      {/* A real dialog: inside the drawer it stays clickable and keeps focus. */}
      <DialogPrimitive.Root open={isOpen} onOpenChange={setIsOpen}>
        <DialogPrimitive.Portal>
          {/* Holds the page still behind the editor, and lets the editor's own list scroll. */}
          <DialogPrimitive.Overlay className="fixed inset-0 z-[100]" />
          <DialogPrimitive.Content
            className="fixed inset-0 z-[100] flex items-start justify-center overflow-hidden p-4 max-md:p-2"
            aria-modal="true"
            aria-describedby={undefined}
          >
            <button
              type="button"
              className="absolute inset-0 z-0 bg-slate-900/60 backdrop-blur-sm"
              aria-label="Close media editor"
              tabIndex={-1}
              onClick={() => setIsOpen(false)}
            />
            <div className="relative z-10 flex max-h-[calc(100dvh-2rem)] w-full max-md:max-h-[calc(100dvh-1rem)] max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/40 bg-white shadow-2xl">
              <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Media editor</p>
                  <DialogPrimitive.Title className="truncate text-lg font-semibold text-slate-900">
                    {modalTitle}
                  </DialogPrimitive.Title>
                </div>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="flex size-11 shrink-0 items-center justify-center rounded-full border border-slate-300 text-slate-500 transition hover:border-slate-400 hover:text-slate-900"
                  aria-label="Close media editor"
                >
                  <X className="h-4 w-4" />
                </button>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 max-md:px-2 max-md:pt-2">
                {isLoading || isLoadPending ? (
                  <p className="pb-5 text-sm text-slate-500">Loading media library...</p>
                ) : loadError ? (
                  <div className="space-y-3 pb-5">
                    <p role="alert" className="text-sm text-rose-600">{loadError}</p>
                    <Button type="button" variant="secondary" size="sm" className="max-md:min-h-11" onClick={loadLibrary}>
                      Try again
                    </Button>
                  </div>
                ) : (
                  <PlannerContentMediaEditor
                    contentId={contentId}
                    initialMedia={initialMedia}
                    mediaLibrary={library ?? []}
                    placement={placement}
                    platform={platform}
                    returnToPlannerAfterSave={false}
                    disableRouterRefresh
                    onUpdated={handleUpdated}
                    onRefused={onRefused}
                    onLibraryUpdate={handleLibraryUpdate}
                  />
                )}
              </div>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
