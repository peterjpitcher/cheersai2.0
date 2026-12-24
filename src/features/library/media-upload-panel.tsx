'use client';

import { CloudUpload, Loader2 } from 'lucide-react';
import { useCallback, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MediaLibraryPickerGrid } from '@/features/library/media-library-picker-grid';
import { UPLOAD_ACCEPT, UPLOAD_HINT, validateMediaFile } from '@/lib/media/upload';
import type { MediaAssetSummary } from '@/lib/library/data';
import { finaliseMediaUpload, requestMediaUpload } from '@/app/(app)/library/actions';
import { useAuth } from '@/components/providers/auth-provider';
import { generateImageDerivatives } from '@/lib/library/client-derivatives';
import { uploadPinVariant } from '@/lib/library/upload-pin-variant';
import { ownerMessage, unwrapRefusal } from '@/lib/errors/owner-message';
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
  accountId,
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
}: MediaUploadPanelProps): React.JSX.Element {
  const pinterest = useAuth()?.features?.pinterest === true;
  const [activeTab, setActiveTab] = useState('dropzone');
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState<UploadingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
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

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      const files = e.dataTransfer?.files;
      if (files?.length) {
        void processFiles(Array.from(files));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountId],
  );

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (files?.length) {
        void processFiles(Array.from(files));
      }
      // Reset input so re-selecting the same file triggers onChange
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountId],
  );

  // Process uploaded files using the signed-URL upload pattern
  const processFiles = async (files: File[]): Promise<void> => {
    setError(null);

    for (const file of files) {
      // Client-side validation
      const validationError = validateMediaFile(file);
      if (validationError) {
        setError(validationError.message);
        continue;
      }

      const tempId = `${file.name}-${Date.now()}`;
      setUploading((prev) => [...prev, { id: tempId, name: file.name, progress: 'uploading' }]);

      try {
        // Request signed upload URL
        const { assetId, uploadUrl, storagePath, derivativeUploadUrls, mediaType } =
          unwrapRefusal(await requestMediaUpload({
            fileName: file.name,
            mimeType: file.type,
            size: file.size,
          }));

        updateProgress(tempId, 'processing');

        // Upload file to signed URL
        const response = await fetch(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });

        if (!response.ok) {
          throw new Error(`Upload failed with status ${response.status}`);
        }

        // Generate derivatives for images
        let derivedVariants: Record<string, string> | undefined;
        let aspectClass: 'square' | 'story' | 'landscape' | undefined;

        if (mediaType === 'image' && derivativeUploadUrls) {
          try {
            const { blobs: derivatives, aspectClass: detectedClass } =
              await generateImageDerivatives(file, { pinterest });
            aspectClass = detectedClass;
            const uploadedVariants: Record<string, string> = {};

            for (const [variant, info] of Object.entries(derivativeUploadUrls) as Array<
              [string, { uploadUrl: string; storagePath: string; contentType: string }]
            >) {
              if (!info) continue;
              const blob = derivatives[variant as keyof typeof derivatives];
              if (!blob) continue;
              if (variant === 'pin') {
                if (await uploadPinVariant(info, blob)) uploadedVariants.pin = info.storagePath;
                continue;
              }

              const derivativeResponse = await fetch(info.uploadUrl, {
                method: 'PUT',
                headers: { 'Content-Type': info.contentType },
                body: blob,
              });

              if (!derivativeResponse.ok) {
                throw new Error(`Derivative upload failed (${variant})`);
              }

              uploadedVariants[variant] = info.storagePath;
            }

            if (Object.keys(uploadedVariants).length) {
              derivedVariants = uploadedVariants;
            }
          } catch (derivativeError) {
            console.error('[media-upload] derivative generation failed', derivativeError);
          }
        }

        // Finalise: insert DB record, get summary with preview URL
        const summary = unwrapRefusal(await finaliseMediaUpload({
          assetId,
          fileName: file.name,
          mimeType: file.type,
          size: file.size,
          storagePath,
          derivedVariants,
          aspectClass,
          tags: uploadTags,
        }));

        updateProgress(tempId, 'complete');

        if (summary) {
          onUploadComplete(summary);
        }
      } catch (err) {
        console.error('[media-upload] upload failed', err);
        updateProgress(tempId, 'error');
        setError(ownerMessage(err, 'That upload failed. Please try again.'));
      }
    }
  };

  const updateProgress = (id: string, progress: UploadingFile['progress']): void => {
    setUploading((prev) =>
      prev.map((item) => (item.id === id ? { ...item, progress } : item)),
    );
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

        {/* Upload progress */}
        {uploading.length > 0 && (
          <div className="mt-3 space-y-2">
            {uploading.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between rounded-[var(--r-md)] border border-[var(--c-line)] bg-[var(--c-card)] px-3 py-2 text-[13px]"
              >
                <span className="truncate text-[var(--c-ink)]">{item.name}</span>
                <span className="ml-2 shrink-0 text-[11px] text-[var(--c-ink-3)]">
                  {item.progress === 'uploading' && (
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Uploading
                    </span>
                  )}
                  {item.progress === 'processing' && (
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Processing
                    </span>
                  )}
                  {item.progress === 'complete' && 'Ready'}
                  {item.progress === 'error' && (
                    <span className="text-rose-500">Failed</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Error message */}
        {error && (
          <p className="mt-2 text-[11px] text-rose-500">{error}</p>
        )}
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

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface UploadingFile {
  id: string;
  name: string;
  progress: 'uploading' | 'processing' | 'complete' | 'error';
}
