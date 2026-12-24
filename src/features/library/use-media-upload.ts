"use client";

import { useRef, useState } from "react";

import { useAuth } from "@/components/providers/auth-provider";
import { ownerMessage } from "@/lib/errors/owner-message";
import type { MediaAssetSummary } from "@/lib/library/data";
import { uploadPicture, type UploadAttempt } from "@/lib/library/upload-picture";
import { validateMediaFile } from "@/lib/media/upload";

export interface UploadItem {
  id: string;
  name: string;
  status: "preparing" | "uploading" | "saving" | "tagging" | "complete" | "error";
  /** Whole per cent of the picture sent. */
  percent: number;
  error?: string;
  canRetry?: boolean;
}

export interface UploadResult {
  file: File;
  summary?: MediaAssetSummary;
  error?: string;
}

interface UseMediaUploadOptions {
  tags?: string[];
  /** Called as each picture is saved, including one saved on a second try. */
  onUploaded?: (summary: MediaAssetSummary) => void | Promise<void>;
  /** Optional work after saving, shown as "Auto-tagging". A failure leaves the picture saved. */
  enrich?: (summary: MediaAssetSummary) => Promise<void>;
}

/** The upload list every upload screen shows, one file at a time. */
export function useMediaUpload({ tags, onUploaded, enrich }: UseMediaUploadOptions = {}) {
  const pinterest = useAuth()?.features?.pinterest === true;
  const [items, setItems] = useState<UploadItem[]>([]);
  const files = useRef(new Map<string, File>());
  const unsettled = useRef(new Map<string, UploadAttempt>());
  const count = useRef(0);

  const update = (id: string, patch: Partial<UploadItem>) =>
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  const run = async (id: string, file: File): Promise<UploadResult> => {
    const problem = validateMediaFile(file);
    if (problem) {
      update(id, { status: "error", error: problem.message, canRetry: false });
      return { file, error: problem.message };
    }
    update(id, { status: "preparing", percent: 0, error: undefined, canRetry: false });
    let summary: MediaAssetSummary;
    try {
      summary = await uploadPicture(file, {
        pinterest,
        tags,
        onStage: (status) => update(id, { status }),
        onProgress: (fraction) => update(id, { percent: Math.round(fraction * 100) }),
        earlier: unsettled.current.get(id),
        onUnsettled: (attempt) => {
          if (attempt) unsettled.current.set(id, attempt);
          else unsettled.current.delete(id);
        },
      });
    } catch (error) {
      console.error("[library] upload failed", error);
      const message = ownerMessage(error, "That upload failed. Please try again.");
      update(id, { status: "error", error: message, canRetry: true });
      return { file, error: message };
    }
    files.current.delete(id);
    await onUploaded?.(summary);
    if (enrich) {
      update(id, { status: "tagging" });
      try {
        await enrich(summary);
      } catch (error) {
        console.error("[library] auto name/tag failed", error);
      }
    }
    update(id, { status: "complete" });
    return { file, summary };
  };

  const upload = async (chosen: Iterable<File>): Promise<UploadResult[]> => {
    const queued = Array.from(chosen, (file) => {
      const id = `${++count.current}-${file.name}`;
      files.current.set(id, file);
      return { id, file };
    });
    setItems((prev) => [
      ...queued.map(({ id, file }) => ({ id, name: file.name, status: "preparing" as const, percent: 0 })),
      ...prev,
    ]);
    const results: UploadResult[] = [];
    for (const { id, file } of queued) results.push(await run(id, file));
    return results;
  };

  const retry = async (id: string): Promise<UploadResult[]> => {
    const file = files.current.get(id);
    return file ? [await run(id, file)] : [];
  };

  const isUploading = items.some((item) => item.status !== "complete" && item.status !== "error");

  return { items, isUploading, upload, retry };
}
