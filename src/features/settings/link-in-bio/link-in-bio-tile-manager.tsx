"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { useToast } from "@/components/providers/toast-provider";
import { useAuth } from "@/components/providers/auth-provider";
import type { MediaAssetSummary } from "@/lib/library/data";
import type { LinkInBioTile } from "@/lib/link-in-bio/types";
import { LINK_IN_BIO_MEDIA_TAG } from "@/lib/library/system-tags";
import {
  LinkInBioTileFormValues,
  linkInBioTileFormSchema,
} from "@/features/settings/schema";
import {
  removeLinkInBioTile,
  reorderLinkInBioTilesSettings,
  upsertLinkInBioTileSettings,
} from "@/app/(app)/settings/actions";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  MediaFrameRawImage,
  MediaFrameVideo,
  resolveMediaPlacement,
} from "@/components/media/media-frame";
import { MediaUploadPanel } from "@/features/library/media-upload-panel";

interface LinkInBioTileManagerProps {
  tiles: LinkInBioTile[];
  mediaAssets: MediaAssetSummary[];
}

/* Shared style objects for design tokens */
const cardStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
  boxShadow: "var(--sh-xs)",
};

const inputStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
  color: "var(--c-ink)",
  boxShadow: "var(--sh-xs)",
};

const formCardStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-2xl)",
  boxShadow: "var(--sh-md)",
};

function getAssetPlacement(asset: MediaAssetSummary) {
  return resolveMediaPlacement({ placement: asset.previewShape });
}

export function LinkInBioTileManager({ tiles, mediaAssets }: LinkInBioTileManagerProps) {
  const router = useRouter();
  const toast = useToast();
  const { confirm, confirmDialog } = useConfirm();
  const user = useAuth();
  const [isPending, startTransition] = useTransition();
  const [activeTileId, setActiveTileId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [libraryItems, setLibraryItems] = useState<MediaAssetSummary[]>(mediaAssets);

  useEffect(() => {
    setLibraryItems(mediaAssets);
  }, [mediaAssets]);

  const mediaById = useMemo(() => {
    const map = new Map<string, MediaAssetSummary>();
    for (const asset of libraryItems) {
      map.set(asset.id, asset);
    }
    return map;
  }, [libraryItems]);

  const sortedTiles = useMemo(
    () => [...tiles].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt)),
    [tiles],
  );

  const activeTile = useMemo(() => sortedTiles.find((tile) => tile.id === activeTileId) ?? null, [sortedTiles, activeTileId]);

  const form = useForm<LinkInBioTileFormValues>({
    resolver: zodResolver(linkInBioTileFormSchema) as Resolver<LinkInBioTileFormValues>,
    defaultValues: {
      enabled: true,
    },
  });

  const selectedMediaAssetId = useWatch({ control: form.control, name: "mediaAssetId" });
  const selectedMedia = selectedMediaAssetId ? mediaById.get(selectedMediaAssetId) : undefined;

  const resetForm = () => {
    // Empty strings, not undefined: an input reset to undefined keeps what the last tile put in it.
    form.reset({
      id: "",
      title: "",
      subtitle: "",
      ctaLabel: "",
      ctaUrl: "",
      mediaAssetId: "",
      enabled: true,
    });
    setActiveTileId(null);
    setIsCreating(false);
  };

  const handleCreate = () => {
    resetForm();
    setIsCreating(true);
  };

  const handleEdit = (tileId: string) => {
    const tile = sortedTiles.find((item) => item.id === tileId);
    if (!tile) return;
    form.reset({
      id: tile.id,
      title: tile.title,
      subtitle: tile.subtitle ?? "",
      ctaLabel: tile.ctaLabel,
      ctaUrl: tile.ctaUrl,
      mediaAssetId: tile.mediaAssetId ?? "",
      enabled: tile.enabled,
    });
    setActiveTileId(tile.id);
    setIsCreating(false);
  };

  const handleSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      try {
        const result = await upsertLinkInBioTileSettings(values);
        if (result.error !== undefined) {
          toast.error("Could not save tile", { description: result.error });
          return;
        }
        router.refresh();
        resetForm();
        toast.success(values.id ? "Tile updated" : "Tile created");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error("Could not save tile", {
          description: "Please try again.",
        });
      }
    });
  }, () => {
    toast.error("Tile not saved", {
      description: "Check the highlighted fields and try again.",
    });
  });

  const handleDelete = async (tileId: string) => {
    const tile = sortedTiles.find((item) => item.id === tileId);
    const confirmed = await confirm({
      title: `Delete the tile "${tile?.title ?? ""}"?`,
      description: "It comes off your link in bio page straight away. It cannot be undone.",
      confirmLabel: "Delete",
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await removeLinkInBioTile(tileId);
        if (result.error !== undefined) {
          toast.error("Could not delete tile", { description: result.error });
          return;
        }
        router.refresh();
        if (activeTileId === tileId) {
          resetForm();
        }
        toast.success("Tile deleted");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error("Could not delete tile", {
          description: "Please try again.",
        });
      }
    });
  };

  const handleUploadedMedia = (asset: MediaAssetSummary) => {
    if (asset.mediaType !== "image") return;
    setLibraryItems((current) => [asset, ...current.filter((item) => item.id !== asset.id)]);
    form.setValue("mediaAssetId", asset.id, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };

  const clearSelectedMedia = () => {
    form.setValue("mediaAssetId", "", { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };

  const moveTile = (tileId: string, direction: "up" | "down") => {
    const index = sortedTiles.findIndex((tile) => tile.id === tileId);
    if (index === -1) return;
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= sortedTiles.length) return;

    const reordered = [...sortedTiles];
    const [removed] = reordered.splice(index, 1);
    reordered.splice(target, 0, removed);

    startTransition(async () => {
      try {
        const result = await reorderLinkInBioTilesSettings({ tileIds: reordered.map((tile) => tile.id) });
        if (result.error !== undefined) {
          toast.error("Could not reorder tiles", { description: result.error });
          return;
        }
        router.refresh();
        toast.success("Tile order updated");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error("Could not reorder tiles", {
          description: "Please try again.",
        });
      }
    });
  };

  return (
    <div className="space-y-6">
      {confirmDialog}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>Always-on tiles</h3>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
            Showcase evergreen offers or experiences. Tiles appear before scheduled campaigns on the public page.
          </p>
        </div>
        <Button type="button" onClick={handleCreate} disabled={isPending} size="sm" className="min-h-11">
          New tile
        </Button>
      </div>

      {sortedTiles.length === 0 ? (
        <p
          className="px-4 py-6 text-sm"
          style={{
            backgroundColor: "var(--c-paper)",
            border: "1px solid var(--c-line)",
            borderRadius: "var(--r-xl)",
            color: "var(--c-ink-3)",
          }}
        >
          No tiles yet. Create your first evergreen block to appear ahead of campaign posts.
        </p>
      ) : (
        <div className="space-y-3">
          {sortedTiles.map((tile, index) => {
            const media = tile.mediaAssetId ? mediaById.get(tile.mediaAssetId) : undefined;
            return (
            <div
              key={tile.id}
              className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
              style={cardStyle}
            >
              <div className="flex flex-1 items-start gap-3">
                {media ? (
                  media.previewUrl ? (
                    media.mediaType === "video" ? (
                      <MediaFrameVideo
                        src={media.previewUrl}
                        placement={getAssetPlacement(media)}
                        size="thumb"
                        className="mx-0 shrink-0 border-[var(--c-line)] bg-[var(--c-paper)]"
                      />
                    ) : (
                      <MediaFrameRawImage
                        src={media.previewUrl}
                        alt={media.fileName ?? tile.title}
                        placement={getAssetPlacement(media)}
                        size="thumb"
                        className="mx-0 shrink-0 border-[var(--c-line)] bg-[var(--c-paper)]"
                      />
                    )
                  ) : (
                    <div
                      className="flex h-20 w-20 flex-shrink-0 items-center justify-center overflow-hidden"
                      style={{
                        backgroundColor: "var(--c-paper)",
                        border: "1px solid var(--c-line)",
                        borderRadius: "var(--r-lg)",
                      }}
                    >
                      <span className="px-2 text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--c-ink-3)" }}>
                        Preview pending
                      </span>
                    </div>
                  )
                ) : null}
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>{tile.title}</p>
                  {tile.subtitle ? <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>{tile.subtitle}</p> : null}
                  <p className="mt-1 break-all text-xs" style={{ color: "var(--c-ink-3)" }}>
                    {tile.ctaLabel} → {tile.ctaUrl}
                  </p>
                  {!tile.enabled ? (
                    <span
                      className="mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
                      style={{
                        backgroundColor: "var(--c-orange-soft)",
                        color: "var(--c-orange-hi)",
                      }}
                    >
                      Disabled
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  onClick={() => moveTile(tile.id, "up")}
                  disabled={isPending || index === 0}
                  size="sm"
                  className="min-h-11"
                >
                  Up
                </Button>
                <Button
                  type="button"
                  onClick={() => moveTile(tile.id, "down")}
                  disabled={isPending || index === sortedTiles.length - 1}
                  size="sm"
                  className="min-h-11"
                >
                  Down
                </Button>
                <Button
                  type="button"
                  onClick={() => handleEdit(tile.id)}
                  disabled={isPending}
                  size="sm"
                  variant="outline"
                  className="min-h-11"
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  onClick={() => void handleDelete(tile.id)}
                  disabled={isPending}
                  size="sm"
                  variant="destructive"
                  className="min-h-11"
                >
                  Delete
                </Button>
              </div>
            </div>
            );
          })}
        </div>
      )}

      {(isCreating || activeTile) && (
        <form
          onSubmit={handleSubmit}
          className="space-y-5 px-5 py-5"
          style={formCardStyle}
        >
          <div className="flex items-center justify-between">
            <h4 className="text-base font-semibold" style={{ color: "var(--c-ink)" }}>
              {isCreating ? "New tile" : `Edit tile: ${activeTile?.title ?? ""}`}
            </h4>
            <Button type="button" onClick={resetForm} size="sm" variant="outline" className="min-h-11">
              Cancel
            </Button>
          </div>
          <input type="hidden" {...form.register("id")} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label htmlFor="link-tile-title" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Title</label>
              <input
              id="link-tile-title"
                className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
                style={inputStyle}
                {...form.register("title")}
              />
              {form.formState.errors.title ? (
                <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.title.message}</p>
              ) : null}
            </div>
            <div className="space-y-2">
              <label htmlFor="link-tile-cta-label" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>CTA label</label>
              <input
              id="link-tile-cta-label"
                className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
                style={inputStyle}
                placeholder="Book now"
                {...form.register("ctaLabel")}
              />
              {form.formState.errors.ctaLabel ? (
                <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.ctaLabel.message}</p>
              ) : null}
            </div>
            <div className="space-y-2 sm:col-span-2">
              <label htmlFor="link-tile-subtitle" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Subtitle</label>
              <input
              id="link-tile-subtitle"
                className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
                style={inputStyle}
                placeholder="Optional supporting copy"
                {...form.register("subtitle")}
              />
              {form.formState.errors.subtitle ? (
                <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.subtitle.message}</p>
              ) : null}
            </div>
            <div className="space-y-2 sm:col-span-2">
              <label htmlFor="link-tile-cta-link" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>CTA link</label>
              <input
              id="link-tile-cta-link"
                className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
                style={inputStyle}
                placeholder="https://"
                {...form.register("ctaUrl")}
              />
              {form.formState.errors.ctaUrl ? (
                <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.ctaUrl.message}</p>
              ) : null}
            </div>
            <div className="space-y-3 sm:col-span-2">
              <input type="hidden" {...form.register("mediaAssetId")} />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <label className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Tile image</label>
                  <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                    Upload a tile image. Tile images stay with the link-in-bio page and do not appear in the regular Library.
                  </p>
                </div>
                {selectedMedia ? (
                  <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={clearSelectedMedia}>
                    Remove image
                  </Button>
                ) : null}
              </div>

              {selectedMedia ? (
                <div
                  className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center"
                  style={{
                    backgroundColor: "var(--c-paper)",
                    border: "1px solid var(--c-line)",
                    borderRadius: "var(--r-xl)",
                  }}
                >
                  {selectedMedia.previewUrl ? (
                    selectedMedia.mediaType === "video" ? (
                      <MediaFrameVideo
                        src={selectedMedia.previewUrl}
                        placement={getAssetPlacement(selectedMedia)}
                        size="calendar"
                        className="mx-0 border-[var(--c-line)] bg-[var(--c-card)]"
                      />
                    ) : (
                      <MediaFrameRawImage
                        src={selectedMedia.previewUrl}
                        alt={selectedMedia.fileName ?? "Selected tile image"}
                        placement={getAssetPlacement(selectedMedia)}
                        size="calendar"
                        className="mx-0 border-[var(--c-line)] bg-[var(--c-card)]"
                      />
                    )
                  ) : (
                    <div
                      className="flex h-28 w-full items-center justify-center overflow-hidden sm:w-28"
                      style={{
                        backgroundColor: "var(--c-card)",
                        border: "1px solid var(--c-line)",
                        borderRadius: "var(--r-lg)",
                      }}
                    >
                      <span className="px-2 text-center text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--c-ink-3)" }}>
                        Preview pending
                      </span>
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold" style={{ color: "var(--c-ink)" }}>
                      {selectedMedia.fileName}
                    </p>
                    <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                      Selected image
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="[&_button]:min-h-11">
                <MediaUploadPanel
                  accountId={user?.accountId ?? ""}
                  onUploadComplete={handleUploadedMedia}
                  showLibraryTab={false}
                  showUrlTab={false}
                  uploadTags={[LINK_IN_BIO_MEDIA_TAG]}
                />
              </div>
            </div>
            <div className="flex min-h-11 items-center gap-3">
              <input type="checkbox" id="link-in-bio-tile-enabled" className="h-5 w-5" {...form.register("enabled")} />
              <label htmlFor="link-in-bio-tile-enabled" className="flex min-h-11 items-center text-sm font-medium" style={{ color: "var(--c-ink)" }}>
                Tile enabled
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-3">
            <Button type="button" onClick={resetForm} size="sm" variant="outline" className="min-h-11">
              Cancel
            </Button>
            <Button type="submit" disabled={isPending} size="sm" className="min-h-11">
              {isPending ? "Saving…" : "Save tile"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
