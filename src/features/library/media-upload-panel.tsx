'use client';

import { CloudUpload } from 'lucide-react';
import { useCallback, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MediaLibraryPickerGrid } from '@/features/library/media-library-picker-grid';
import { UploadList } from '@/features/library/upload-list';
import { useMediaUpload } from '@/features/library/use-media-upload';
import { UPLOAD_ACCEPT, UPLOAD_HINT } from '@/lib/media/upload';
import type { MediaAssetSummary } from '@/lib/library/data';
import clsx from 'clsx';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface MediaUploadPanelProps {
  accountId: string;
  onUploadComplete: (item: MediaAssetSummary) => void;
  /** Existing library items for the "Library" tab picker */
  libraryItems?: MediaAssetSummary[];
  /** Callback when selecting from existing library */
  onLibrarySelect?: (id: string) => void;
  /** Callback when grouped library selection changes, including group select/clear. */
  onLibrarySelectionChange?: (ids: string[]) => void;
  /** Keep parent library state in sync when assets are hidden, deleted, or edited inside the picker. */
  onLibraryItemsChange?: Dispatch<SetStateAction<MediaAssetSummary[]>>;
  /** Notifies the parent when an asset disappears from the picker. */
  onLibraryAssetRemoved?: (id: string) => void;
  /** Currently selected IDs (for library tab) */
  selectedIds?: string[];
  /** Hide the placeholder URL import tab in contexts where only upload/library are useful. */
  showUrlTab?: boolean;
  /** Hide existing media picker in contexts where uploads must stay scoped. */
  showLibraryTab?: boolean;
  /** Tags to apply when finalising uploaded assets. */
  uploadTags?: string[];
  /** Offer only this kind of picture from the library. */
  libraryType?: 'image';
}

// ---------------------------------------------------------------------------
// MediaUploadPanel
// ---------------------------------------------------------------------------

/**
 * Media upload panel (D-12):
 * - Drop Zone (drag-drop + browse) with upload progress
 * - Library (pick from existing media in selectable mode)
 * - URL (paste an image URL - stretch goal)
 *
 * Validates file type and size (see lib/media/upload) before upload.
 */
export function MediaUploadPanel({
  onUploadComplete,
  libraryItems = [],
  onLibrarySelect,
  onLibrarySelectionChange,
  onLibraryItemsChange,
  onLibraryAssetRemoved,
  selectedIds = [],
  showUrlTab = true,
  showLibraryTab = true,
  uploadTags = [],
  libraryType,
}: MediaUploadPanelProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState('dropzone');
  const [isDragging, setIsDragging] = useState(false);
  const uploads = useMediaUpload({ tags: uploadTags, onUploaded: onUploadComplete });
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Drag-and-drop handlers
  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = e.dataTransfer?.files;
    if (files?.length) {
      void uploads.upload(Array.from(files));
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files?.length) {
      void uploads.upload(Array.from(files));
    }
    // Reset input so re-selecting the same file triggers onChange
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleLibrarySelectionChange = (ids: string[]) => {
    if (onLibrarySelectionChange) {
      onLibrarySelectionChange(ids);
      return;
    }

    const previous = new Set(selectedIds);
    const next = new Set(ids);
    const changedIds = [
      ...selectedIds.filter((id) => !next.has(id)),
      ...ids.filter((id) => !previous.has(id)),
    ];
    if (changedIds.length === 1) {
      onLibrarySelect?.(changedIds[0]);
    }
  };

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab}>
      <TabsList className="w-full justify-start">
        <TabsTrigger value="dropzone">Upload</TabsTrigger>
        {showLibraryTab ? <TabsTrigger value="library">Library</TabsTrigger> : null}
        {showUrlTab ? <TabsTrigger value="url">URL</TabsTrigger> : null}
      </TabsList>

      {/* Drop Zone Tab */}
      <TabsContent value="dropzone">
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={clsx(
            'rounded-[var(--r-lg)] border-[1.5px] border-dashed p-8 text-center transition-colors',
            isDragging
              ? 'border-[var(--c-orange)] bg-[var(--c-orange-soft)]'
              : 'border-[var(--c-line-2)] bg-transparent hover:border-[var(--c-orange)]/40',
          )}
        >
          <CloudUpload className="mx-auto h-8 w-8 text-[var(--c-ink-3)]" />
          <p className="mt-3 text-[13px] text-[var(--c-ink-3)]">
            Drag and drop images here, or{' '}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="font-semibold text-[var(--c-orange)] underline-offset-2 hover:underline"
            >
              browse files
            </button>
          </p>
          <p className="mt-1 text-[11px] text-[var(--c-ink-4)]">
            {UPLOAD_HINT}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={UPLOAD_ACCEPT}
            onChange={handleFileSelect}
            className="hidden"
          />
        </div>

        <div className="mt-3">
          <UploadList items={uploads.items} onRetry={(id) => void uploads.retry(id)} />
        </div>
      </TabsContent>

      {/* Library Tab */}
      {showLibraryTab ? (
        <TabsContent value="library">
          <MediaLibraryPickerGrid
            items={libraryItems}
            selectedIds={selectedIds}
            onSelectionChange={onLibrarySelect || onLibrarySelectionChange ? handleLibrarySelectionChange : undefined}
            onItemsChange={onLibraryItemsChange}
            onAssetRemoved={onLibraryAssetRemoved}
            onlyType={libraryType}
          />
        </TabsContent>
      ) : null}

      {showUrlTab ? (
        <TabsContent value="url">
          <div className="rounded-[var(--r-lg)] border-[1.5px] border-dashed border-[var(--c-line-2)] p-6 text-center">
            <p className="text-[13px] text-[var(--c-ink-3)]">
              Paste an image URL to import. Coming soon.
            </p>
          </div>
        </TabsContent>
      ) : null}
    </Tabs>
  );
}
