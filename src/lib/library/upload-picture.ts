"use client";

import { discardMediaUpload, finaliseMediaUpload, requestMediaUpload } from "@/app/(app)/library/actions";
import { OwnerError, unwrapRefusal } from "@/lib/errors/owner-message";
import { generateImageDerivatives } from "@/lib/library/client-derivatives";
import type { MediaAssetSummary } from "@/lib/library/data";
import { putFile } from "@/lib/library/put-file";
import { validateMediaFile } from "@/lib/media/upload";

export const RESIZE_FAILED =
  "We could not resize this picture, so it was not saved. Try again, or save it as a JPEG and upload that.";

/** Sizes a picture can do without: the app falls back to another. */
const OPTIONAL_SIZES = new Set(["pin", "thumb"]);

export const NOT_CHECKED =
  "We could not check whether this picture was saved. Try again once you are back online.";

/** An upload whose outcome is not yet known. */
export interface UploadAttempt {
  assetId: string;
  storagePath: string;
}

export type UploadStage = "preparing" | "uploading" | "saving";

export interface UploadPictureOptions {
  /** The brand has Pinterest switched on: also make the pin size. */
  pinterest?: boolean;
  tags?: string[];
  onStage?: (stage: UploadStage) => void;
  /** How much of the picture itself has been sent, from 0 to 1. */
  onProgress?: (fraction: number) => void;
  /** A try that ended without knowing whether it saved. It is asked about first. */
  earlier?: UploadAttempt;
  /** Given the try to hold on to, or nothing once that has been settled. */
  onUnsettled?: (attempt: UploadAttempt | undefined) => void;
}

/** Removes what an unsaved try left behind, or returns the picture if it was saved. */
async function settle(attempt: UploadAttempt): Promise<{ saved?: MediaAssetSummary; known: boolean }> {
  try {
    const { saved, unsure } = await discardMediaUpload(attempt);
    return { saved, known: !unsure };
  } catch (error) {
    console.error("[library] could not check or remove a failed upload", error);
    return { known: false };
  }
}

/**
 * The one way a picture is uploaded: checked, resized in the browser, sent,
 * then recorded. It either returns the saved picture or throws, and a throw
 * leaves nothing behind. An OwnerError's words are for the screen.
 */
export async function uploadPicture(
  file: File,
  { pinterest = false, tags, onStage, onProgress, earlier, onUnsettled }: UploadPictureOptions = {},
): Promise<MediaAssetSummary> {
  const problem = validateMediaFile(file);
  if (problem) throw new OwnerError(problem.message);

  if (earlier) {
    onStage?.("saving");
    const { saved, known } = await settle(earlier);
    if (!known) throw new OwnerError(NOT_CHECKED);
    onUnsettled?.(undefined);
    if (saved) return saved;
  }

  // Resized first, so a picture the browser cannot read is never sent.
  onStage?.("preparing");
  let resized: Awaited<ReturnType<typeof generateImageDerivatives>>;
  try {
    resized = await generateImageDerivatives(file, { pinterest });
  } catch (error) {
    console.error("[library] resize failed", error);
    throw new OwnerError(RESIZE_FAILED);
  }

  const { assetId, uploadUrl, storagePath, derivativeUploadUrls } = unwrapRefusal(
    await requestMediaUpload({ fileName: file.name, mimeType: file.type, size: file.size }),
  );

  try {
    onStage?.("uploading");
    await putFile(uploadUrl, file, file.type, onProgress ?? (() => undefined));

    const derivedVariants: Record<string, string> = {};
    for (const [size, target] of Object.entries(derivativeUploadUrls ?? {})) {
      if (!target) continue;
      try {
        const blob = resized.blobs[size as keyof typeof resized.blobs];
        if (!blob) throw new OwnerError(RESIZE_FAILED);
        await putFile(target.uploadUrl, blob, target.contentType);
        derivedVariants[size] = target.storagePath;
      } catch (error) {
        if (!OPTIONAL_SIZES.has(size)) throw error;
        console.error(`[library] ${size} size failed`, error);
      }
    }

    onStage?.("saving");
    const summary = unwrapRefusal(
      await finaliseMediaUpload({
        assetId,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        storagePath,
        derivedVariants,
        aspectClass: resized.aspectClass,
        ...(tags?.length ? { tags } : {}),
      }),
    );
    if (!summary) throw new OwnerError("That upload could not be saved. Please try again.");
    return summary;
  } catch (error) {
    // The server keeps the files if the picture was in fact saved, and says so.
    const attempt = { assetId, storagePath };
    const { saved, known } = await settle(attempt);
    if (saved) return saved;
    if (!known) onUnsettled?.(attempt);
    throw error;
  }
}
