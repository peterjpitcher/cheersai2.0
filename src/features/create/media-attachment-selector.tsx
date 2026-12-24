"use client";

import { Image as ImageIcon, Upload, Video, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { MediaAssetSummary } from "@/lib/library/data";
import type { MediaAssetInput } from "@/lib/create/schema";
import { fetchMediaAssetPreviewUrl } from "@/app/(app)/library/actions";
import { UPLOAD_ACCEPT, UPLOAD_HINT } from "@/lib/media/upload";
import { MediaLibraryPickerGrid } from "@/features/library/media-library-picker-grid";
import { UploadList } from "@/features/library/upload-list";
import { useMediaUpload, type UploadResult } from "@/features/library/use-media-upload";

const STATUS_LABEL: Record<MediaAssetSummary["processedStatus"], string> = {
  pending: "Pending",
  processing: "Processing",
  ready: "Ready",
  failed: "Failed",
  skipped: "Skipped",
};

interface MediaAttachmentSelectorProps {
  assets: MediaAssetSummary[];
  selected: MediaAssetInput[];
  onChange: (next: MediaAssetInput[]) => void;
  label: string;
  description?: string;
  emptyHint?: string;
  onLibraryUpdate?: Dispatch<SetStateAction<MediaAssetSummary[]>>;
  /**
   * Placement the attachments will publish to. Story placement narrows both
   * what can be picked and how many, because the publish worker will only
   * accept a single ready image with a 1080x1920 derivative.
   */
  placement?: "feed" | "story";
  /** One image only, for posts going to Facebook or Instagram. */
  singleImage?: boolean;
}

/**
 * Story placement has a hard media contract the publish worker enforces: one
 * ready image with a 1080x1920 derivative. Gate selection on it so a user
 * cannot attach media that could never publish as a story.
 */
export function isStoryAssetSelectable(asset: MediaAssetSummary): boolean {
  return (
    asset.processedStatus === "ready" &&
    asset.mediaType === "image" &&
    typeof asset.derivedVariants?.story === "string" &&
    asset.derivedVariants.story.length > 0
  );
}

function isFeedAssetSelectable(asset: MediaAssetSummary): boolean {
  return asset.processedStatus === "ready";
}

function isImageAssetSelectable(asset: MediaAssetSummary): boolean {
  return isFeedAssetSelectable(asset) && asset.mediaType === "image";
}

function mergeSelections(existing: MediaAssetInput[], additions: MediaAssetInput[]) {
  if (!additions.length) {
    return existing;
  }

  const next = [...existing];
  const seen = new Set(existing.map((item) => item.assetId));
  let changed = false;
  for (const addition of additions) {
    if (seen.has(addition.assetId)) continue;
    seen.add(addition.assetId);
    next.push(addition);
    changed = true;
  }
  return changed ? next : existing;
}

export function MediaAttachmentSelector({
  assets,
  selected,
  onChange,
  label,
  description,
  emptyHint = "Upload media in the Library to attach it here.",
  onLibraryUpdate,
  placement = "feed",
  singleImage = false,
}: MediaAttachmentSelectorProps) {
  const isStoryPlacement = placement === "story";
  const takesOneImage = isStoryPlacement || singleImage;
  const selectedIds = useMemo(() => new Set(selected.map((item) => item.assetId)), [selected]);
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploads = useMediaUpload({
    onUploaded: (summary) => onLibraryUpdate?.((prev) => [summary, ...prev.filter((asset) => asset.id !== summary.id)]),
  });
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Map<string, string>>(() => new Map());
  const previewUrlsRef = useRef(previewUrls);
  const attemptedPreviewAssetIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    previewUrlsRef.current = previewUrls;
  }, [previewUrls]);

  useEffect(() => {
    let cancelled = false;

    const ensurePreviews = async () => {
      // Candidate ids that need a fetched preview: library assets without an
      // inline preview, plus any currently-selected asset that is NOT in the
      // (hidden-filtered) library — those are attached-but-hidden and must still
      // render their thumbnail so the owner can see what is on the post.
      const candidateIds = new Set<string>();
      for (const asset of assets) {
        if (!asset.previewUrl) candidateIds.add(asset.id);
      }
      for (const item of selected) {
        if (!assetById.has(item.assetId)) candidateIds.add(item.assetId);
      }

      attemptedPreviewAssetIdsRef.current.forEach((assetId) => {
        if (!candidateIds.has(assetId)) {
          attemptedPreviewAssetIdsRef.current.delete(assetId);
        }
      });

      const idsToFetch = [...candidateIds].filter((assetId) => {
        if (previewUrlsRef.current.has(assetId)) return false;
        if (attemptedPreviewAssetIdsRef.current.has(assetId)) return false;
        return true;
      });

      if (!idsToFetch.length) return;

      idsToFetch.forEach((assetId) => {
        attemptedPreviewAssetIdsRef.current.add(assetId);
      });

      const resolved = await Promise.all(
        idsToFetch.map(async (assetId) => {
          try {
            const url = await fetchMediaAssetPreviewUrl(assetId);
            return url ? ([assetId, url] as const) : null;
          } catch (error) {
            console.warn("[media-selector] failed to refresh preview", { assetId, error });
            return null;
          }
        }),
      );

      if (cancelled) return;

      setPreviewUrls((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const entry of resolved) {
          if (!entry) continue;
          const [assetId, url] = entry;
          if (next.has(assetId)) continue;
          next.set(assetId, url);
          changed = true;
        }
        return changed ? next : prev;
      });
    };

    void ensurePreviews();

    return () => {
      cancelled = true;
    };
  }, [assets, selected, assetById]);

  const handleAssetUpdated = (updated: MediaAssetSummary) => {
    if (selectedIds.has(updated.id)) {
      onChange(
        selected.map((item) =>
          item.assetId === updated.id
            ? {
                ...item,
                fileName: updated.fileName,
                mediaType: updated.mediaType,
              }
            : item,
        ),
      );
    }
  };

  const handleSelectionChange = useCallback(
    (nextIds: string[]) => {
      const existingById = new Map(selected.map((item) => [item.assetId, item]));
      // A story publishes exactly one image, and the grid appends each new pick,
      // so keep the most recent one rather than silently building a selection
      // the publish worker would reject.
      const effectiveIds = takesOneImage ? nextIds.slice(-1) : nextIds;
      const next = effectiveIds.flatMap((assetId) => {
        const asset = assetById.get(assetId);
        const existing = existingById.get(assetId);
        if (!asset) {
          return existing ? [existing] : [];
        }
        return [
          {
            assetId: asset.id,
            mediaType: asset.mediaType,
            fileName: asset.fileName,
          } satisfies MediaAssetInput,
        ];
      });
      onChange(next);
    },
    [assetById, takesOneImage, onChange, selected],
  );

  const removeAsset = (assetId: string) => {
    onChange(selected.filter((item) => item.assetId !== assetId));
  };

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  /** Attach what was saved. A failed file stays in the list with its reason. */
  const attachUploaded = (results: UploadResult[]) => {
    const saved = results.flatMap((result) => (result.summary ? [result.summary] : []));
    const video = takesOneImage ? saved.find((summary) => summary.mediaType !== "image") : undefined;
    const additions = saved
      .filter((summary) => !takesOneImage || summary.mediaType === "image")
      .map((summary) => ({ assetId: summary.id, mediaType: summary.mediaType, fileName: summary.fileName }));

    if (additions.length) {
      // A story carries one image, so an upload replaces the selection rather
      // than adding to it.
      const nextSelection = takesOneImage ? additions.slice(-1) : mergeSelections(selected, additions);
      if (nextSelection !== selected) {
        onChange(nextSelection);
      }
    }

    if (video) {
      setUploadMessage(`${video.fileName} is a video. It is in your library, but this post takes an image.`);
    } else if (saved.length) {
      setUploadMessage(`${saved.length} file${saved.length > 1 ? "s" : ""} uploaded.`);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploadMessage(null);
    attachUploaded(await uploads.upload(Array.from(files)));
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-slate-900">{label}</p>
          {description ? <p className="text-xs text-slate-500">{description}</p> : null}
          <p className="text-xs text-slate-500">{UPLOAD_HINT}</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          {uploads.isUploading ? <span className="text-slate-600">Uploading…</span> : null}
          <button
            type="button"
            onClick={handleUploadClick}
            className="flex items-center gap-1 rounded-full border border-slate-200 px-3 py-1 max-md:min-h-11 text-xs font-semibold text-slate-600 transition hover:border-slate-400"
          >
            <Upload className="h-3.5 w-3.5" />
            Upload media
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept={UPLOAD_ACCEPT}
            multiple={!takesOneImage}
            onChange={(event) => void handleFiles(event.target.files)}
            className="hidden"
          />
        </div>
      </div>

      <UploadList items={uploads.items} onRetry={(id) => void uploads.retry(id).then(attachUploaded)} />
      {uploadMessage ? <p className="text-xs text-slate-500">{uploadMessage}</p> : null}

      {selected.length ? (
        <div className="flex w-full flex-wrap gap-2">
          {selected.map((item) => {
            // Resolve from the library first; for attached-but-hidden media the
            // asset is absent from the library, so fall back to the selection's
            // own metadata and the separately-fetched preview url.
            const asset = assetById.get(item.assetId);
            const mediaType = asset?.mediaType ?? item.mediaType;
            const previewSrc = asset?.thumbnailUrl ?? asset?.previewUrl ?? previewUrls.get(item.assetId);
            const label = asset?.fileName ?? item.fileName ?? item.assetId;

            return (
              <div
                key={item.assetId}
                className="flex min-w-[140px] flex-1 items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm"
              >
                <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-lg bg-slate-100">
                  {previewSrc ? (
                    mediaType === "video" ? (
                      <video src={previewSrc} className="max-h-full max-w-full object-contain" preload="metadata" muted />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={previewSrc} alt={label} className="max-h-full max-w-full object-contain" loading="lazy" />
                    )
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-500">
                      {mediaType === "video" ? <Video className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-slate-800">{label}</p>
                  <p className="text-[11px] text-slate-500">{asset ? STATUS_LABEL[asset.processedStatus] : "Attached"}</p>
                </div>
                <button
                  type="button"
                  onClick={() => removeAsset(item.assetId)}
                  className="flex items-center justify-center rounded-full bg-white/80 p-2 text-slate-500 transition hover:text-slate-900 max-md:size-11"
                  aria-label="Remove attachment"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-slate-500">No media attached yet.</p>
      )}

      <MediaLibraryPickerGrid
        items={assets}
        selectedIds={selected.map((item) => item.assetId)}
        onSelectionChange={handleSelectionChange}
        onItemsChange={onLibraryUpdate}
        onAssetUpdated={handleAssetUpdated}
        emptyHint={emptyHint}
        selectLabel="Attach"
        selectedLabel="Selected"
        getPreviewUrl={(asset) => asset.previewUrl ?? previewUrls.get(asset.id)}
        isAssetSelectable={
          isStoryPlacement ? isStoryAssetSelectable : singleImage ? isImageAssetSelectable : isFeedAssetSelectable
        }
        getUnavailableLabel={(asset) => {
          if (asset.processedStatus === "skipped") return "Unsupported";
          if (asset.processedStatus !== "ready") return "Processing";
          if (isStoryPlacement && asset.mediaType !== "image") return "Not for stories";
          if (singleImage && asset.mediaType !== "image") return "Images only";
          if (isStoryPlacement && !isStoryAssetSelectable(asset)) return "No story crop";
          return null;
        }}
      />
    </div>
  );
}
