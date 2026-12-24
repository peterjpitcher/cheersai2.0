/**
 * Building a MediaAssetSummary from a media_assets row, previews signed.
 *
 * Extracted from `src/app/(app)/library/actions.ts` so the artwork importer can
 * hand the wizard exactly the same object the browser upload path produces. The
 * wizard resolves selected media ids against its library list, so an importer
 * that returned only an id would select something with no thumbnail, no story
 * preview and no readiness signal.
 *
 * It has to live outside the actions file rather than simply be exported from
 * it: `'use server'` modules may only export async functions, and `mapToSummary`
 * is synchronous.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { signMediaPaths } from "@/lib/library/sign";
import { normaliseTags } from "@/lib/library/tags";
import { mustRead } from "@/lib/supabase/read";
import {
  resolvePreviewCandidates,
  resolveStoryDerivativePath,
  resolveThumbnailPath,
  type MediaAssetSummary,
  type PreviewCandidate,
} from "@/lib/library/data";

export interface MediaAssetSummaryRow {
  id: string;
  file_name: string | null;
  media_type: "image" | "video";
  tags?: string[] | null;
  uploaded_at: string;
  size_bytes: number | null;
  storage_path: string;
  processed_status: "pending" | "processing" | "ready" | "failed" | "skipped" | null;
  processed_at: string | null;
  derived_variants: Record<string, string> | null;
  aspect_class?: "square" | "story" | "landscape" | null;
}

export async function signPreviewFromCandidates(
  supabase: SupabaseClient,
  candidates: PreviewCandidate[],
): Promise<{ url?: string; shape: "square" | "story" }> {
  const signed = await trySign(supabase, candidates.map((candidate) => candidate.path));
  const found = candidates.find((candidate) => signed.has(candidate.path));
  return found ? { url: signed.get(found.path), shape: found.shape } : { url: undefined, shape: "square" };
}

/** A picture that cannot be signed is shown without a preview. */
async function trySign(supabase: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  try {
    return await signMediaPaths(supabase, paths);
  } catch (error) {
    console.error("[library] failed to sign media previews", error);
    return new Map();
  }
}

/**
 * A summary with its preview, story and small pictures signed in one request.
 * The story link comes from derived_variants.story and nothing else, because
 * the publish worker accepts only that for a story.
 */
export async function signedSummary(
  supabase: SupabaseClient,
  row: MediaAssetSummaryRow,
): Promise<MediaAssetSummary> {
  const candidates = resolvePreviewCandidates({
    storagePath: row.storage_path,
    derivedVariants: row.derived_variants ?? {},
    aspectClass: row.aspect_class ?? "square",
    placement: "feed",
  });
  const storyPath = resolveStoryDerivativePath(row.derived_variants);
  const thumbnailPath = resolveThumbnailPath(row.derived_variants);
  const signed = await trySign(supabase, [
    ...candidates.map((candidate) => candidate.path),
    ...(storyPath ? [storyPath] : []),
    ...(thumbnailPath ? [thumbnailPath] : []),
  ]);
  const preview = candidates.find((candidate) => signed.has(candidate.path));
  return mapToSummary(
    row,
    preview ? signed.get(preview.path) : undefined,
    preview?.shape ?? "square",
    storyPath ? signed.get(storyPath) : undefined,
    thumbnailPath ? signed.get(thumbnailPath) : undefined,
  );
}

export function mapToSummary(
  row: MediaAssetSummaryRow,
  previewUrl?: string,
  previewShape: "square" | "story" = "square",
  storyPreviewUrl?: string,
  thumbnailUrl?: string,
): MediaAssetSummary {
  return {
    id: row.id,
    fileName: row.file_name ?? row.id,
    mediaType: row.media_type,
    tags: normaliseTags(row.tags),
    uploadedAt: row.uploaded_at,
    sizeBytes: row.size_bytes ?? undefined,
    storagePath: row.storage_path,
    processedStatus: (row.processed_status ?? "pending") as MediaAssetSummary["processedStatus"],
    processedAt: row.processed_at ?? undefined,
    derivedVariants: row.derived_variants ?? {},
    aspectClass: (row.aspect_class ?? "square") as MediaAssetSummary["aspectClass"],
    previewUrl,
    storyPreviewUrl,
    thumbnailUrl,
    previewShape,
  };
}

/** The column list every summary caller needs. Kept here so they cannot drift. */
export const MEDIA_ASSET_SUMMARY_COLUMNS =
  "id, file_name, media_type, tags, uploaded_at, size_bytes, storage_path, processed_status, processed_at, derived_variants, aspect_class";

/** Load one asset and sign its feed and story previews. Account-scoped. */
export async function loadMediaAssetSummary(
  supabase: SupabaseClient,
  accountId: string,
  assetId: string,
): Promise<MediaAssetSummary | null> {
  const data = await mustRead(
    supabase
      .from("media_assets")
      .select(MEDIA_ASSET_SUMMARY_COLUMNS)
      .eq("id", assetId)
      .eq("account_id", accountId)
      .maybeSingle(),
    'this picture',
  );

  if (!data) return null;

  return signedSummary(supabase, data as unknown as MediaAssetSummaryRow);
}
