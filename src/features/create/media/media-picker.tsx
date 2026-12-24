'use client';

import { ChevronLeft, ChevronRight, GripVertical, X } from 'lucide-react';
import Image from 'next/image';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { MediaUploadPanel } from '@/features/library/media-upload-panel';
import { updateMediaAsset } from '@/app/(app)/library/actions';
import type { MediaAssetSummary } from '@/lib/library/data';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface MediaPickerProps {
  /** IDs of currently selected media */
  selectedMediaIds: string[];
  /** Callback when selection changes */
  onMediaChange: (ids: string[]) => void;
  /** Campaign name for auto-tagging uploads (D-13) */
  campaignName?: string;
  /** Current account ID for uploads */
  accountId: string;
  /** Full library items for browse/select */
  libraryItems?: MediaAssetSummary[];
  /**
   * Notifies the parent when the library contents change (e.g. a new upload),
   * so the parent's library state stays in sync. Without this, freshly uploaded
   * assets live only inside this component and become unresolvable in later
   * wizard steps that look selected ids up in the parent's library.
   */
  onLibraryItemsChange?: Dispatch<SetStateAction<MediaAssetSummary[]>>;
  /** One image only: Facebook and Instagram posts cannot carry more, or a video. */
  singleImage?: boolean;
}

// ---------------------------------------------------------------------------
// MediaPicker
// ---------------------------------------------------------------------------

/**
 * Inline media picker for the create wizard (D-12).
 * Wraps MediaUploadPanel with wizard-specific behaviour:
 * - Shows selected media as a reorderable thumbnail strip
 * - Auto-tags new uploads with campaignName if provided (D-13)
 * - Remove button on each selected thumbnail
 */
export function MediaPicker({
  selectedMediaIds,
  onMediaChange,
  campaignName,
  accountId,
  libraryItems = [],
  onLibraryItemsChange,
  singleImage = false,
}: MediaPickerProps): React.JSX.Element {
  // The parent's list is the list, so media that arrives after this opens is shown.
  // A copy of its own is kept only when there is no parent to keep one.
  const [ownItems, setOwnItems] = useState<MediaAssetSummary[]>(libraryItems);
  const allItems = onLibraryItemsChange ? libraryItems : ownItems;
  // Several uploads finish one after another: each adds to the last choice, not
  // to the choice there was when the upload started.
  const selectedRef = useRef(selectedMediaIds);
  useEffect(() => {
    selectedRef.current = selectedMediaIds;
  }, [selectedMediaIds]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The generate-step preview resolves selected media against the wizard's
  // library, so a change goes there.
  const applyLibraryChange = useCallback<Dispatch<SetStateAction<MediaAssetSummary[]>>>(
    (action) => {
      if (onLibraryItemsChange) onLibraryItemsChange(action);
      else setOwnItems(action);
    },
    [onLibraryItemsChange],
  );

  // Find selected items maintaining order
  const selectedItems = selectedMediaIds
    .map((id) => allItems.find((item) => item.id === id))
    .filter((item): item is MediaAssetSummary => item !== undefined);

  // Handle new upload completion -- auto-tag with campaign name
  const handleUploadComplete = useCallback(
    async (item: MediaAssetSummary) => {
      applyLibraryChange((prev) => [item, ...prev]);
      if (singleImage && item.mediaType !== 'image') {
        setNotice(`${item.fileName} is a video. It is in your library, but Facebook and Instagram posts take an image.`);
        return;
      }
      setNotice(null);
      selectedRef.current = singleImage ? [item.id] : [...selectedRef.current, item.id];
      onMediaChange(selectedRef.current);

      // Auto-tag with campaign name (D-13)
      if (campaignName?.trim()) {
        try {
          await updateMediaAsset({
            assetId: item.id,
            tags: [...item.tags, campaignName.trim()],
          });
        } catch (err) {
          console.error('[media-picker] auto-tag failed', err);
        }
      }
    },
    [onMediaChange, campaignName, applyLibraryChange, singleImage],
  );

  // Handle selecting from library tab
  const handleLibrarySelect = useCallback(
    (id: string) => {
      if (selectedMediaIds.includes(id)) {
        onMediaChange(selectedMediaIds.filter((mid) => mid !== id));
      } else {
        onMediaChange(singleImage ? [id] : [...selectedMediaIds, id]);
      }
    },
    [selectedMediaIds, onMediaChange, singleImage],
  );

  const handleLibrarySelectionChange = useCallback(
    (ids: string[]) => {
      // The newest pick replaces the one before.
      onMediaChange(singleImage ? ids.slice(-1) : ids);
    },
    [onMediaChange, singleImage],
  );

  // Remove a selected item
  const handleRemove = useCallback(
    (id: string) => {
      onMediaChange(selectedMediaIds.filter((mid) => mid !== id));
    },
    [selectedMediaIds, onMediaChange],
  );

  // Basic drag reorder for carousel order
  const handleDragStart = useCallback((index: number) => {
    setDragIndex(index);
  }, []);

  const handleDragEnter = useCallback((index: number) => {
    setDragOverIndex(index);
  }, []);

  const handleDragEnd = useCallback(() => {
    if (dragIndex !== null && dragOverIndex !== null && dragIndex !== dragOverIndex) {
      const reordered = [...selectedMediaIds];
      const [moved] = reordered.splice(dragIndex, 1);
      reordered.splice(dragOverIndex, 0, moved);
      onMediaChange(reordered);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  }, [dragIndex, dragOverIndex, selectedMediaIds, onMediaChange]);

  /** Reordering without a drag, for a phone or a keyboard. */
  const handleMove = (index: number, step: -1 | 1) => {
    const reordered = [...selectedMediaIds];
    const from = reordered.indexOf(selectedItems[index].id);
    const to = reordered.indexOf(selectedItems[index + step].id);
    [reordered[from], reordered[to]] = [reordered[to], reordered[from]];
    onMediaChange(reordered);
  };

  return (
    <div className="space-y-4">
      {/* Selected media thumbnail strip */}
      {selectedItems.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            {singleImage && selectedItems.length === 1
              ? '1 selected'
              : singleImage
                ? `${selectedItems.length} selected. Choose a single image.`
                : `${selectedItems.length} selected. Drag, or use the arrows, to reorder.`}
          </p>
          <div className="flex flex-wrap gap-2">
            {selectedItems.map((item, index) => (
              <div
                key={item.id}
                draggable
                onDragStart={() => handleDragStart(index)}
                onDragEnter={() => handleDragEnter(index)}
                onDragEnd={handleDragEnd}
                onDragOver={(e) => e.preventDefault()}
                className={cn(
                  'group relative flex items-center gap-1 rounded-lg border border-border bg-card p-1 transition',
                  dragIndex === index && 'opacity-50',
                  dragOverIndex === index && dragIndex !== index && 'border-primary',
                )}
              >
                <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-muted-foreground active:cursor-grabbing" />
                <div className="relative h-14 w-14 overflow-hidden rounded bg-muted">
                  {item.previewUrl ? (
                    <Image
                      src={item.thumbnailUrl ?? item.previewUrl}
                      alt={item.fileName}
                      fill
                      sizes="56px"
                      className="object-contain"
                      unoptimized
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[10px] text-muted-foreground">
                      No preview
                    </div>
                  )}
                </div>
                {selectedItems.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleMove(index, -1)}
                      disabled={index === 0}
                      className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent disabled:opacity-30"
                      aria-label={`Move ${item.fileName} earlier`}
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMove(index, 1)}
                      disabled={index === selectedItems.length - 1}
                      className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent disabled:opacity-30"
                      aria-label={`Move ${item.fileName} later`}
                    >
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => handleRemove(item.id)}
                  className="flex h-11 w-11 items-center justify-center rounded-md text-destructive hover:bg-accent"
                  aria-label={`Remove ${item.fileName}`}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {notice && (
        <p role="alert" className="text-xs text-destructive">
          {notice}
        </p>
      )}

      {/* Upload panel */}
      <MediaUploadPanel
        accountId={accountId}
        onUploadComplete={handleUploadComplete}
        libraryItems={singleImage ? allItems.filter((item) => item.mediaType === 'image') : allItems}
        libraryType={singleImage ? 'image' : undefined}
        onLibrarySelect={handleLibrarySelect}
        onLibrarySelectionChange={handleLibrarySelectionChange}
        onLibraryItemsChange={applyLibraryChange}
        selectedIds={selectedMediaIds}
      />
    </div>
  );
}
