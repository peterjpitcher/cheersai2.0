"use client";

import { useRef, useState } from "react";

import { finaliseMediaUpload, requestMediaUpload } from "@/app/(app)/library/actions";
import { useAuth } from "@/components/providers/auth-provider";
import { generateImageDerivatives } from "@/lib/library/client-derivatives";
import { uploadPinVariant } from "@/lib/library/upload-pin-variant";
import type { MediaAssetSummary } from "@/lib/library/data";
import { ownerMessage, unwrapRefusal } from "@/lib/errors/owner-message";

interface UploadPanelProps {
  onAssetReady?: (asset: MediaAssetSummary) => void;
}

interface UploadingAsset {
  id: string;
  name: string;
  status: "uploading" | "processing" | "complete" | "error";
  error?: string;
}

export function UploadPanel({ onAssetReady }: UploadPanelProps) {
  const pinterest = useAuth()?.features?.pinterest === true;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<UploadingAsset[]>([]);

  const handleFiles = async (files: FileList | null) => {
    if (!files?.length) return;

    const fileArray = Array.from(files);

    for (const file of fileArray) {
      const tempId = `${file.name}-${Date.now()}`;
      setUploading((prev) => [
        { id: tempId, name: file.name, status: "uploading" },
        ...prev,
      ]);

      try {
        const { assetId, uploadUrl, storagePath, derivativeUploadUrls, mediaType } = unwrapRefusal(await requestMediaUpload({
          fileName: file.name,
          mimeType: file.type,
          size: file.size,
        }));

        updateStatus(tempId, "processing");

        const response = await fetch(uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Type": file.type,
          },
          body: file,
        });

        if (!response.ok) {
          throw new Error(`Upload failed with status ${response.status}`);
        }

        let derivedVariants: Record<string, string> | undefined;
        let aspectClass: "square" | "story" | "landscape" | undefined;

        if (mediaType === "image" && derivativeUploadUrls) {
          try {
            const { blobs: derivatives, aspectClass: detectedClass } = await generateImageDerivatives(file, { pinterest });
            aspectClass = detectedClass;
            const variantEntries = Object.entries(derivativeUploadUrls) as Array<
              [keyof typeof derivativeUploadUrls, { uploadUrl: string; storagePath: string; contentType: string }]
            >;
            const uploadedVariants: Record<string, string> = {};

            for (const [variantKey, info] of variantEntries) {
              if (!info) continue;
              const blob = derivatives[variantKey];
              if (!blob) continue;
              if (variantKey === "pin") {
                if (await uploadPinVariant(info, blob)) uploadedVariants.pin = info.storagePath;
                continue;
              }

              const uploadResponse = await fetch(info.uploadUrl, {
                method: "PUT",
                headers: {
                  "Content-Type": info.contentType,
                },
                body: blob,
              });

              if (!uploadResponse.ok) {
                throw new Error(`Derivative upload failed (${variantKey}) status ${uploadResponse.status}`);
              }

              uploadedVariants[variantKey] = info.storagePath;
            }

            if (Object.keys(uploadedVariants).length) {
              derivedVariants = uploadedVariants;
            }
          } catch (derivativeError) {
            console.error("[library] derivative generation failed", derivativeError);
          }
        }

        const summary = unwrapRefusal(await finaliseMediaUpload({
          assetId,
          fileName: file.name,
          mimeType: file.type,
          size: file.size,
          storagePath,
          derivedVariants,
          aspectClass,
        }));

        updateStatus(tempId, "complete");
        if (summary) {
          onAssetReady?.(summary);
        }
      } catch (error) {
        console.error("[library] upload failed", error);
        updateStatus(tempId, "error", ownerMessage(error, "That upload failed. Please try again."));
      }
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const updateStatus = (tempId: string, status: UploadingAsset["status"], error?: string) => {
    setUploading((prev) =>
      prev.map((item) =>
        item.id === tempId
          ? {
              ...item,
              status,
              error,
            }
          : item,
      ),
    );
  };

  return (
    <div className="rounded-[var(--r-lg)] border-[1.5px] border-dashed border-[var(--c-line-2)] p-6 text-center">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => void handleFiles(event.target.files)}
      />
      <p className="text-[13px] text-[var(--c-ink-3)]">
        Drag and drop images or videos, or
        <button
          type="button"
          className="ml-1 font-semibold text-[var(--c-ink)] underline"
          onClick={() => fileInputRef.current?.click()}
        >
          browse files
        </button>
        .
      </p>
      <p className="mt-2 text-[11px] text-[var(--c-ink-4)]">
        Images are resized in your browser before upload; videos keep their original format.
      </p>
      {uploading.length > 0 && (
        <div className="mt-6 space-y-2 text-left">
          {uploading.map((item) => (
            <div
              key={item.id}
              className="flex flex-col rounded-[var(--r-lg)] border border-[var(--c-line)] bg-[var(--c-card)] px-4 py-2 text-[13px] text-[var(--c-ink-2)] sm:flex-row sm:items-center sm:justify-between"
            >
              <span>{item.name}</span>
              <span className="text-[11px] font-medium uppercase text-[var(--c-ink-3)]">
                {item.status === "uploading" && "Requesting slot"}
                {item.status === "processing" && "Uploading"}
                {item.status === "complete" && "Ready"}
                {item.status === "error" && "Failed"}
              </span>
              {item.error ? (
                <span className="text-[11px] text-rose-500">{item.error}</span>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
