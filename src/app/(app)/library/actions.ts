"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL } from "@/lib/media/upload";
import { replaceInWizardDrafts } from "@/lib/library/replace-in-drafts";
import { expireLinkPage } from "@/lib/link-in-bio/cache";
import { buildMediaFileName, generateMediaNameAndTags, MAX_MEDIA_TAGS } from "@/lib/ai/media-tagging";
import { requireAuthContext } from "@/lib/auth/server";
import { MEDIA_BUCKET } from "@/lib/constants";
import { assertEditable, claimForEdit, readPublishJobs } from "@/lib/content/assert-editable";
import { postIdsWithSentJobs } from "@/lib/content/sent-posts";
import { findAssetUse, type AssetUseReason } from "@/lib/library/asset-use";
import { ensureLibraryCopies } from "@/lib/library/library-copies";
import { listMediaAssets, listMediaPage, type MediaPage } from "@/lib/library/data";
import { normaliseTag, normaliseTags } from "@/lib/library/tags";
import { SYSTEM_MEDIA_TAGS } from "@/lib/library/system-tags";
import { createServiceSupabaseClient } from "@/lib/supabase/service";
import type { MediaAssetSummary } from "@/lib/library/data";
import { signMediaPaths } from "@/lib/library/sign";
import {
  MEDIA_ASSET_SUMMARY_COLUMNS,
  signedSummary,
  signPreviewFromCandidates,
} from "@/lib/library/summary";
import {
  resolvePreviewCandidates,
  normaliseStoragePath,
  type PreviewPlacement,
} from "@/lib/library/data";
import { requireEntitledContext } from "@/lib/billing/entitlement-server";
import { OwnerError, ownerMessage } from "@/lib/errors/owner-message";
import { mustRead } from "@/lib/supabase/read";

const REVALIDATE_PATHS = ["/library", "/create", "/planner", "/campaigns", "/link-in-bio", "/tournaments"] as const;

interface RequestUploadInput {
  fileName: string;
  mimeType: string;
  size: number;
}

type MediaType = "image" | "video";

type DerivativeKey = "story" | "square" | "landscape" | "pin" | "thumb";

type ReplacementMediaAssetRow = {
  id: string;
  account_id: string;
  storage_path: string;
  file_name: string;
  media_type: MediaType;
  mime_type: string | null;
  size_bytes: number | null;
  tags: string[] | null;
  processed_status: MediaAssetSummary["processedStatus"] | null;
  processed_at: string | null;
  derived_variants: Record<string, string> | null;
  aspect_class: MediaAssetSummary["aspectClass"] | null;
};

type ContentVariantMediaRow = {
  id: string;
  content_item_id: string;
  media_ids: string[] | null;
};

type AttachmentRow = {
  id: string;
  content_item_id: string;
};

type IdRow = { id: string };

interface SignedUpload {
  uploadUrl: string;
  storagePath: string;
  contentType: string;
}

interface RequestUploadResult {
  assetId: string;
  uploadUrl: string;
  storagePath: string;
  derivativeUploadUrls?: Partial<Record<DerivativeKey, SignedUpload>>;
  mediaType: MediaType;
}

/** A refusal written for the owner comes back to the screen; production hides the text of a thrown one. */
interface Refused {
  error: string;
}

async function orRefused<T>(run: () => Promise<T>): Promise<T | Refused> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OwnerError) return { error: error.message };
    throw error;
  }
}

export async function requestMediaUpload(input: RequestUploadInput) {
  return orRefused(() => createUploadUrls(input));
}

async function createUploadUrls(input: RequestUploadInput) {
  const { accountId, features } = await requireEntitledContext('create');
  const supabase = createServiceSupabaseClient();

  // The browser checks first and shows the message; the bucket enforces the size on the file itself.
  // A browser can report no type for a file, which is treated as an image.
  if (input.size > MAX_UPLOAD_BYTES || (input.mimeType && !input.mimeType.startsWith("image/"))) {
    throw new OwnerError(`Only images up to ${MAX_UPLOAD_LABEL} can be uploaded.`);
  }

  const assetId = crypto.randomUUID();
  const safeFileName = sanitiseFileName(input.fileName, assetId);
  const storagePath = `${accountId}/${assetId}/${safeFileName}`;

  const mediaType = deriveMediaType(input.mimeType);

  const { data, error } = await supabase.storage
    .from(MEDIA_BUCKET)
    .createSignedUploadUrl(storagePath, { upsert: true });

  if (error || !data?.signedUrl) {
    throw error ?? new Error("Failed to create upload URL");
  }

  let derivativeUploadUrls: RequestUploadResult["derivativeUploadUrls"] = undefined;

  if (mediaType === "image") {
    const variants: Record<DerivativeKey, string> = {
      square: `derived/${assetId}/square.jpg`,
      story: `derived/${assetId}/story.jpg`,
      landscape: `derived/${assetId}/landscape.jpg`,
      // The small picture grids and tiles show.
      thumb: `derived/${assetId}/thumb.jpg`,
      // The 2:3 pin size is for brands with Pinterest only.
      ...(features?.pinterest === true ? { pin: `derived/${assetId}/pin.jpg` } : {}),
    } as Record<DerivativeKey, string>;

    const uploads: Partial<Record<DerivativeKey, SignedUpload>> = {};
    await Promise.all(
      (Object.entries(variants) as Array<[DerivativeKey, string]>).map(async ([key, path]) => {
        const { data: variantData, error: variantError } = await supabase.storage
          .from(MEDIA_BUCKET)
          .createSignedUploadUrl(path, { upsert: true });

        if (variantError || !variantData?.signedUrl) {
          console.error("[library] failed to create signed upload url for derivative", {
            assetId,
            variant: key,
            error: variantError,
          });
          return;
        }

        uploads[key] = {
          uploadUrl: variantData.signedUrl,
          storagePath: path,
          contentType: "image/jpeg",
        };
      }),
    );

    // A picture without these sizes cannot be posted, so say so now.
    if (!uploads.square || !uploads.story || !uploads.landscape) {
      throw new OwnerError("The upload could not be started. Please try again.");
    }
    if (Object.keys(uploads).length) {
      derivativeUploadUrls = uploads;
    }
  }

  return {
    assetId,
    uploadUrl: data.signedUrl,
    storagePath,
    derivativeUploadUrls,
    mediaType,
  } satisfies RequestUploadResult;
}

const finaliseUploadSchema = z.object({
  assetId: z.string().uuid(),
  fileName: z.string().min(1).max(512),
  // A browser can report no type for a file, which is treated as an image.
  mimeType: z.string().max(255).regex(/^$|^image\//),
  size: z.number().int().nonnegative().max(MAX_UPLOAD_BYTES),
  storagePath: z.string().min(1).max(1024),
  // Only which sizes were uploaded is taken from this. The paths are built here.
  derivedVariants: z.record(z.string().max(32), z.string().max(1024)).optional(),
  aspectClass: z.enum(["square", "story", "landscape"]).optional(),
  tags: z.array(z.string().max(200)).max(200).optional(),
});

type FinaliseUploadInput = z.infer<typeof finaliseUploadSchema>;

const UPLOAD_REFUSED = "That upload could not be saved. Please upload the file again.";

export async function finaliseMediaUpload(input: FinaliseUploadInput) {
  return orRefused(() => finaliseUpload(input));
}

async function finaliseUpload(input: FinaliseUploadInput) {
  const { accountId, features } = await requireEntitledContext('create');
  const supabase = createServiceSupabaseClient();

  const parsed = finaliseUploadSchema.safeParse(input);
  if (!parsed.success) {
    throw new OwnerError(UPLOAD_REFUSED);
  }
  const upload = parsed.data;

  if (!isBrandUploadPath(upload.storagePath, accountId, upload.assetId)) {
    throw new OwnerError(UPLOAD_REFUSED);
  }

  const mediaType = deriveMediaType(upload.mimeType);
  const nowIso = new Date().toISOString();

  const derivedVariants = buildDerivedVariants({
    assetId: upload.assetId,
    storagePath: upload.storagePath,
    uploaded: upload.derivedVariants ?? {},
    allowPin: features?.pinterest === true,
  });

  const hasImageDerivatives =
    mediaType === "image" && typeof derivedVariants.story === "string" && derivedVariants.story.length > 0;

  const processedStatus: MediaAssetSummary["processedStatus"] =
    mediaType === "image" ? (hasImageDerivatives ? "ready" : "failed") : "ready";
  const tags = normaliseTags(upload.tags);

  // Both tables are checked before either is written: media belongs to one brand.
  const [assetOwner, libraryOwner] = await Promise.all([
    findRowOwner(supabase, "media_assets", upload.assetId),
    findRowOwner(supabase, "media_library", upload.assetId),
  ]);
  if (assetOwner.error) {
    throw assetOwner.error;
  }
  if (isAnotherBrands(assetOwner, accountId) || isAnotherBrands(libraryOwner, accountId)) {
    throw new OwnerError(UPLOAD_REFUSED);
  }

  await writeBrandRow({
    supabase,
    table: "media_assets",
    accountId,
    id: upload.assetId,
    exists: assetOwner.accountId !== null,
    values: {
      storage_path: upload.storagePath,
      file_name: upload.fileName,
      media_type: mediaType,
      mime_type: upload.mimeType,
      size_bytes: upload.size,
      tags,
      processed_status: processedStatus,
      processed_at: processedStatus === "ready" ? nowIso : null,
      derived_variants: derivedVariants,
      ...(upload.aspectClass ? { aspect_class: upload.aspectClass } : {}),
    },
  });

  // The files may have been discarded while this was saving: a picture is only
  // kept while its files are there.
  const needed = [upload.storagePath, ...(derivedVariants.story ? [derivedVariants.story] : [])];
  if (!(await filesArePresent(supabase, needed))) {
    // A picture saved before this call is left as it was.
    if (assetOwner.accountId === null) {
      const { error } = await supabase.from("media_assets").delete().eq("id", upload.assetId).eq("account_id", accountId);
      if (error) console.error("[library] could not remove the row of a missing picture", error);
    }
    throw new OwnerError(UPLOAD_REFUSED);
  }

  // Sync to media_library so v2 content_media_attachments FK is satisfied.
  // Non-blocking (the table may not exist yet), but never silent.
  try {
    if (libraryOwner.error) {
      throw libraryOwner.error;
    }
    await writeBrandRow({
      supabase,
      table: "media_library",
      accountId,
      id: upload.assetId,
      exists: libraryOwner.accountId !== null,
      values: {
        file_name: upload.fileName,
        file_url: upload.storagePath,
        file_type: upload.mimeType,
        file_size_bytes: upload.size,
        tags,
      },
    });
  } catch (error) {
    console.error("[library] media_library sync failed", { assetId: upload.assetId, error });
  }

  const assetRow = await mustRead(
    supabase
      .from("media_assets")
      .select(
        "id, file_name, media_type, tags, uploaded_at, size_bytes, storage_path, processed_status, processed_at, derived_variants, aspect_class",
      )
      .eq("id", upload.assetId)
      .eq("account_id", accountId)
      .maybeSingle(),
    'the saved picture',
  );

  revalidatePath("/library");
  revalidatePath("/create");

  if (!assetRow) {
    return null;
  }

  return signedSummary(supabase, assetRow);
}

/** False when any file is missing, and when it cannot be checked. */
async function filesArePresent(supabase: SupabaseClient, paths: string[]): Promise<boolean> {
  try {
    const checks = await Promise.all(paths.map((path) => supabase.storage.from(MEDIA_BUCKET).exists(path)));
    return checks.every((check) => check.data === true);
  } catch (error) {
    console.error("[library] could not check the files of an upload", error);
    return false;
  }
}

/** A new upload is one file directly inside the brand's own folder for that asset. */
function isBrandUploadPath(storagePath: string, accountId: string, assetId: string) {
  const prefix = `${accountId}/${assetId}/`;
  if (!storagePath.startsWith(prefix) || storagePath.includes("..")) return false;
  const fileName = storagePath.slice(prefix.length);
  return fileName.length > 0 && fileName !== "." && !/[/\\]/.test(fileName);
}

const DERIVATIVE_KEYS: readonly DerivativeKey[] = ["square", "story", "landscape", "pin", "thumb"];

function buildDerivedVariants({
  assetId,
  storagePath,
  uploaded,
  allowPin,
}: {
  assetId: string;
  storagePath: string;
  uploaded: Record<string, string>;
  allowPin: boolean;
}) {
  const result: Record<string, string> = {
    original: storagePath,
  };

  for (const key of DERIVATIVE_KEYS) {
    if (key === "pin" && !allowPin) continue;
    if (uploaded[key]) {
      result[key] = `derived/${assetId}/${key}.jpg`;
    }
  }

  return result;
}

const discardSchema = z.object({ assetId: z.string().uuid(), storagePath: z.string().min(1).max(1024) });

export interface DiscardResult {
  removed: boolean;
  /** The picture had been saved after all. */
  saved?: MediaAssetSummary;
  /** It could not be checked, so ask again before sending the picture again. */
  unsure?: boolean;
}

/**
 * Removes the files of an upload that was never recorded. Anything that may
 * belong to a saved picture is left alone, as is everything when the check fails.
 * A picture this brand did save is handed back: the reply to the save was lost.
 */
export async function discardMediaUpload(input: z.input<typeof discardSchema>): Promise<DiscardResult> {
  const { accountId } = await requireEntitledContext('create');
  const supabase = createServiceSupabaseClient();
  const parsed = discardSchema.safeParse(input);
  if (!parsed.success || !isBrandUploadPath(parsed.data.storagePath, accountId, parsed.data.assetId)) {
    return { removed: false };
  }
  const { assetId, storagePath } = parsed.data;

  // The folder of sizes is not under the brand, so no brand may hold this id.
  const [asset, library] = await Promise.all([
    findRowOwner(supabase, "media_assets", assetId),
    findRowOwner(supabase, "media_library", assetId),
  ]);
  if (asset.error || library.error) {
    return { removed: false, unsure: true };
  }
  if (asset.accountId === accountId) {
    try {
      const row = await mustRead(
        supabase
          .from("media_assets")
          .select(MEDIA_ASSET_SUMMARY_COLUMNS)
          .eq("id", assetId)
          .eq("account_id", accountId)
          .maybeSingle(),
        "the saved picture",
      );
      if (row) return { removed: false, saved: await signedSummary(supabase, row) };
    } catch (error) {
      console.error("[library] could not read back a saved upload", { assetId, error });
    }
    return { removed: false, unsure: true };
  }
  if (asset.accountId !== null || library.accountId !== null) {
    return { removed: false };
  }

  const { error } = await supabase.storage
    .from(MEDIA_BUCKET)
    .remove([storagePath, ...DERIVATIVE_KEYS.map((key) => `derived/${assetId}/${key}.jpg`)]);
  if (error) {
    console.error("[library] failed to remove the files of an unsaved upload", { assetId, error });
    return { removed: false };
  }
  return { removed: true };
}

type BrandMediaTable = "media_assets" | "media_library";

/** Called before the post editor saves, so a picture without a library copy can be attached. */
export async function prepareMediaForPosts(input: { assetIds: string[] }): Promise<{ success?: boolean; error?: string }> {
  const failed = "We could not add your images to this post. Please try again.";
  const { accountId } = await requireEntitledContext('create');
  const parsed = z.array(z.string().uuid()).max(50).safeParse(input.assetIds);
  if (!parsed.success) return { error: failed };
  try {
    const ok = await ensureLibraryCopies(createServiceSupabaseClient(), accountId, parsed.data);
    return ok ? { success: true } : { error: "One or more selected images are not available. Reselect your media." };
  } catch (error) {
    console.error("[library] could not prepare pictures for a post", error);
    return { error: failed };
  }
}

interface RowOwner {
  /** The brand holding this id, or null when no row has it. */
  accountId: string | null;
  error: unknown;
}

// Deliberately not filtered by brand: the question is who holds the id.
async function findRowOwner(supabase: SupabaseClient, table: BrandMediaTable, id: string): Promise<RowOwner> {
  const { data, error } = await supabase
    .from(table)
    .select("account_id")
    .eq("id", id)
    .maybeSingle<{ account_id: string }>();
  return { accountId: data?.account_id ?? null, error };
}

function isAnotherBrands(owner: RowOwner, accountId: string) {
  return owner.accountId !== null && owner.accountId !== accountId;
}

/**
 * Insert a new media row, or update this brand's own one. Never an upsert on id
 * alone: an update is filtered by brand, so a row that appeared under another
 * brand in the meantime is left untouched and the write is refused.
 */
async function writeBrandRow({
  supabase,
  table,
  accountId,
  id,
  exists,
  values,
}: {
  supabase: SupabaseClient;
  table: BrandMediaTable;
  accountId: string;
  id: string;
  exists: boolean;
  values: Record<string, unknown>;
}) {
  if (!exists) {
    const { error } = await supabase.from(table).insert({ id, account_id: accountId, ...values });
    if (!error) return;
    // 23505: another request inserted this id first.
    if (error.code !== "23505") throw error;
  }

  const { data, error } = await supabase
    .from(table)
    .update(values)
    .eq("id", id)
    .eq("account_id", accountId)
    .select("id");
  if (error) throw error;
  if (!data?.length) throw new OwnerError(UPLOAD_REFUSED);
}

const mediaPageSchema = z.object({
  filter: z
    .object({
      type: z.enum(["image", "video"]).optional(),
      tags: z.array(z.string().max(200)).max(50).optional(),
      // Plain words only: each goes into a filter expression.
      excludeTags: z.array(z.string().max(50).regex(/^[\w -]+$/)).max(10).optional(),
      shape: z.literal("square").optional(),
    })
    .optional(),
  cursor: z
    .object({
      before: z.string().datetime({ offset: true }),
      seen: z.array(z.string().uuid()).max(500),
    })
    .nullish(),
});

/** One page of the library for the grid and the pickers. A failure throws, so the screen says so. */
export async function loadMediaPage(input: z.input<typeof mediaPageSchema>): Promise<MediaPage> {
  const { filter, cursor } = mediaPageSchema.parse(input);
  return listMediaPage({ filter, cursor });
}

interface UpdateMediaAssetInput {
  assetId: string;
  fileName?: string;
  tags?: string[];
}

export async function updateMediaAsset(input: UpdateMediaAssetInput) {
  const { accountId } = await requireEntitledContext('create');
  const supabase = createServiceSupabaseClient();

  const trimmedName = input.fileName?.trim();
  const normalisedTags = preserveSystemTags({
    currentTags: await fetchMediaAssetTags({ supabase, accountId, assetId: input.assetId }),
    requestedTags: input.tags,
  });

  const updates: Record<string, unknown> = {
    tags: normalisedTags,
  };

  if (trimmedName && trimmedName.length) {
    updates.file_name = trimmedName;
  }

  await supabase
    .from("media_assets")
    .update(updates)
    .eq("id", input.assetId)
    .eq("account_id", accountId)
    .throwOnError();

  const assetRow = await mustRead(
    supabase
      .from("media_assets")
      .select(
        "id, file_name, media_type, tags, uploaded_at, size_bytes, storage_path, processed_status, processed_at, derived_variants, aspect_class",
      )
      .eq("id", input.assetId)
      .eq("account_id", accountId)
      .maybeSingle(),
    'the saved picture',
  );

  revalidatePath("/library");
  revalidatePath("/create");

  if (!assetRow) {
    return null;
  }

  return signedSummary(supabase, assetRow);
}

/**
 * Auto-name and tag an image asset using OpenAI vision, then persist via
 * {@link updateMediaAsset}. Used by the /library upload flow, which — unlike the
 * create wizard — has no campaign name to tag with.
 *
 * Fails soft: any error (non-image, missing preview, AI/API failure) leaves the
 * asset untouched and returns `null`, so a failed suggestion never blocks an upload.
 */
export async function autoNameAndTagMediaAsset(assetId: string): Promise<MediaAssetSummary | null> {
  try {
    const { accountId } = await requireEntitledContext('create');
    const supabase = createServiceSupabaseClient();

    const assetRow = await mustRead(
      supabase
        .from("media_assets")
        .select("id, file_name, media_type, storage_path, derived_variants, aspect_class")
        .eq("id", assetId)
        .eq("account_id", accountId)
        .maybeSingle<{
          id: string;
          file_name: string | null;
          media_type: MediaType;
          storage_path: string;
          derived_variants: Record<string, string> | null;
          aspect_class: MediaAssetSummary["aspectClass"] | null;
        }>(),
      'the picture to name',
    );

    // Only images can be described by vision; videos and missing rows are skipped.
    if (!assetRow || assetRow.media_type !== "image") {
      return null;
    }

    // Prefer the square derivative (smaller) over the original for a cheaper vision call.
    const { url: imageUrl } = await signPreviewFromCandidates(
      supabase,
      resolvePreviewCandidates({
        storagePath: assetRow.storage_path,
        derivedVariants: assetRow.derived_variants ?? {},
        aspectClass: assetRow.aspect_class,
      }),
    );

    if (!imageUrl) {
      return null;
    }

    // Describe the library as this brand's business; unset (or unreadable) means a pub.
    const brandRow = await mustRead(
      supabase
        .from("brand_profile")
        .select("business_type")
        .eq("account_id", accountId)
        .maybeSingle<{ business_type: string | null }>(),
      'the business type',
    );

    const suggestion = await generateMediaNameAndTags({
      imageUrl,
      usageAccountId: accountId,
      businessType: brandRow?.business_type ?? undefined,
    });

    const originalFileName = assetRow.file_name ?? assetId;
    const fileName = buildMediaFileName(suggestion.name, originalFileName);
    const tags = normaliseTags(suggestion.tags).slice(0, MAX_MEDIA_TAGS);

    // Nothing worth writing — leave the asset as-is.
    if (!tags.length && fileName === originalFileName) {
      return null;
    }

    return await updateMediaAsset({ assetId, fileName, tags });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[library] auto name/tag failed", error);
    return null;
  }
}

async function fetchMediaAssetTags({
  supabase,
  accountId,
  assetId,
}: {
  supabase: SupabaseClient;
  accountId: string;
  assetId: string;
}) {
  const data = await mustRead(
    supabase
      .from("media_assets")
      .select("tags")
      .eq("id", assetId)
      .eq("account_id", accountId)
      .maybeSingle<{ tags: string[] | null }>(),
    'the tags on this picture',
  );

  return data?.tags ?? [];
}

function preserveSystemTags({
  currentTags,
  requestedTags,
}: {
  currentTags: string[] | null | undefined;
  requestedTags: string[] | null | undefined;
}) {
  const userTags = normaliseTags(requestedTags);
  const existingSystemTags = normaliseTags(currentTags)
    .filter((tag) => (SYSTEM_MEDIA_TAGS as readonly string[]).includes(tag));
  return normaliseTags([...userTags, ...existingSystemTags]);
}

interface DeleteMediaAssetInput {
  assetId: string;
}

type DeleteMediaAssetResult =
  | { status: "deleted" }
  /** Used only by posts already sent, so hidden and their picture kept. */
  | { status: "hidden" }
  | { status: "not_found" }
  | { status: "in_use"; reason: AssetUseReason }
  | { status: "check_failed" };

type DeleteMediaAssetAttempt = DeleteMediaAssetResult & { assetId: string; fileName?: string };

export type BulkDeleteMediaAssetsResult = {
  deleted: Array<{ assetId: string; fileName?: string }>;
  inUse: Array<{ assetId: string; reason: AssetUseReason; fileName?: string }>;
  hidden: Array<{ assetId: string; fileName?: string }>;
  notFound: string[];
  errors: Array<{ assetId: string; message: string }>;
};

export type HideMediaAssetsResult = {
  hiddenIds: string[];
  notFound: string[];
};

export type HideByTagResult = HideMediaAssetsResult & {
  tag: string;
  matchedCount: number;
};

export async function deleteMediaAsset(input: DeleteMediaAssetInput): Promise<DeleteMediaAssetResult> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  const result = await deleteAssetRecord({ supabase, accountId, assetId: input.assetId });

  if (result.status === "deleted" || result.status === "hidden") {
    for (const path of REVALIDATE_PATHS) {
      revalidatePath(path);
    }
  }

  return result;
}

export async function bulkDeleteMediaAssets(input: { assetIds: string[] }): Promise<BulkDeleteMediaAssetsResult> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  return performBulkDeletion({
    supabase,
    accountId,
    assetIds: input.assetIds,
    revalidatePaths: REVALIDATE_PATHS,
  });
}

export async function hideMediaAssets(input: { assetIds: string[] }): Promise<HideMediaAssetsResult> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  return performBulkHide({
    supabase,
    accountId,
    assetIds: input.assetIds,
    revalidatePaths: REVALIDATE_PATHS,
  });
}

export async function hideMediaAssetsByTag(tag: string): Promise<HideByTagResult> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();
  const normalisedTag = normaliseTag(tag);

  if (!normalisedTag) {
    throw new Error("Tag is required to hide assets by hashtag.");
  }

  const assetIds = await listAssetIdsByNormalisedTag({ supabase, accountId, normalisedTag });

  const result = await performBulkHide({
    supabase,
    accountId,
    assetIds: Array.from(assetIds),
    revalidatePaths: REVALIDATE_PATHS,
  });

  return { ...result, tag: normalisedTag, matchedCount: assetIds.size };
}

export async function replaceMediaAssetEverywhere(input: { oldAssetId: string; newAssetId: string }) {
  return orRefused(() => replaceEverywhere(input));
}

async function replaceEverywhere(input: { oldAssetId: string; newAssetId: string }) {
  const { accountId } = await requireEntitledContext('create');
  const supabase = createServiceSupabaseClient();

  const oldAssetId = input.oldAssetId?.trim();
  const newAssetId = input.newAssetId?.trim();

  if (!oldAssetId || !newAssetId) {
    throw new OwnerError("Both original and replacement media are required.");
  }
  if (oldAssetId === newAssetId) {
    throw new OwnerError("Choose a different replacement image.");
  }

  const { data: assetRows, error: assetError } = await supabase
    .from("media_assets")
    .select(
      "id, account_id, storage_path, file_name, media_type, mime_type, size_bytes, tags, processed_status, processed_at, derived_variants, aspect_class",
    )
    .eq("account_id", accountId)
    .in("id", [oldAssetId, newAssetId])
    .returns<ReplacementMediaAssetRow[]>();

  if (assetError) {
    throw assetError;
  }

  const oldAsset = assetRows?.find((asset) => asset.id === oldAssetId) ?? null;
  const newAsset = assetRows?.find((asset) => asset.id === newAssetId) ?? null;

  if (!oldAsset) {
    throw new OwnerError("Original media was not found for this account.");
  }
  if (!newAsset) {
    throw new OwnerError("Replacement media was not found for this account.");
  }
  if (oldAsset.media_type !== "image" || newAsset.media_type !== "image") {
    throw new OwnerError("Only image assets can be replaced with this flow.");
  }
  if (newAsset.processed_status !== "ready") {
    throw new OwnerError("Replacement image is still processing. Try again once ready.");
  }

  await syncReplacementAssetToMediaLibrary({ supabase, accountId, asset: newAsset });

  const nowIso = new Date().toISOString();

  // Posts already sent or being sent keep the picture they have. Drafts and Trash are updated.
  const editable = await claimPostsUsing({ supabase, accountId, assetId: oldAssetId });
  const variants = await replaceContentVariantMediaIds({ supabase, accountId, oldAssetId, newAssetId, editable });
  const attachments = await replaceContentMediaAttachments({ supabase, accountId, oldAssetId, newAssetId, editable });
  const drafts = await replaceInWizardDrafts(supabase, accountId, oldAssetId, newAssetId);

  const campaigns = await runMutationReturningCount(
    supabase
      .from("campaigns")
      .update({ hero_media_id: newAssetId, updated_at: nowIso })
      .eq("account_id", accountId)
      .eq("hero_media_id", oldAssetId)
      .select("id"),
  );

  const linkInBioProfiles = await runMutationReturningCount(
    supabase
      .from("link_in_bio_profiles")
      .update({ hero_media_id: newAssetId, hero_image_url: null, updated_at: nowIso })
      .eq("account_id", accountId)
      .eq("hero_media_id", oldAssetId)
      .select("id"),
  );

  const linkInBioTiles = await runMutationReturningCount(
    supabase
      .from("link_in_bio_tiles")
      .update({ media_asset_id: newAssetId, image_url: null, updated_at: nowIso })
      .eq("account_id", accountId)
      .eq("media_asset_id", oldAssetId)
      .select("id"),
  );

  expireLinkPage(accountId);

  const tournamentsSquare = await runMutationReturningCount(
    supabase
      .from("tournaments")
      .update({ base_image_square_id: newAssetId, updated_at: nowIso })
      .eq("account_id", accountId)
      .eq("base_image_square_id", oldAssetId)
      .select("id"),
  );

  const tournamentsStory = await runMutationReturningCount(
    supabase
      .from("tournaments")
      .update({ base_image_story_id: newAssetId, updated_at: nowIso })
      .eq("account_id", accountId)
      .eq("base_image_story_id", oldAssetId)
      .select("id"),
  );

  const meta = await replaceMetaCampaignMediaReferences({ supabase, accountId, oldAssetId, newAssetId });
  const updatedReferences =
    drafts +
    variants +
    attachments.updated +
    attachments.deduped +
    campaigns +
    linkInBioProfiles +
    linkInBioTiles +
    tournamentsSquare +
    tournamentsStory +
    meta.adSets +
    meta.ads;

  // Only hide the old asset once we have verified no planned-post surface still
  // references it, and only after at least one reference was actually changed.
  // Hiding too early is what made stale references invisible and hard to repair.
  const remainingReferences = await countRemainingPlannedPostReferences({ supabase, accountId, oldAssetId });
  const hidden = updatedReferences > 0 && remainingReferences === 0;

  if (hidden) {
    await runMutation(
      supabase
        .from("media_assets")
        .update({ hidden_at: nowIso })
        .eq("account_id", accountId)
        .eq("id", oldAssetId),
    );
  }

  for (const path of REVALIDATE_PATHS) {
    revalidatePath(path);
  }

  return {
    status: hidden
      ? ("replaced" as const)
      : updatedReferences > 0
        ? ("replaced_with_remaining_references" as const)
        : ("replacement_has_no_references" as const),
    oldAssetId,
    newAssetId,
    counts: {
      variants,
      attachments: attachments.updated,
      attachmentsDeduped: attachments.deduped,
      campaigns,
      linkInBioProfiles,
      linkInBioTiles,
      tournamentsSquare,
      tournamentsStory,
      adSets: meta.adSets,
      ads: meta.ads,
    },
    hidden,
    updatedReferences,
    remainingReferences,
  };
}

async function syncReplacementAssetToMediaLibrary({
  supabase,
  accountId,
  asset,
}: {
  supabase: SupabaseClient;
  accountId: string;
  asset: ReplacementMediaAssetRow;
}) {
  const owner = await findRowOwner(supabase, "media_library", asset.id);
  if (owner.error) {
    throw owner.error;
  }
  if (isAnotherBrands(owner, accountId)) {
    throw new OwnerError("Replacement media was not found for this account.");
  }

  await writeBrandRow({
    supabase,
    table: "media_library",
    accountId,
    id: asset.id,
    exists: owner.accountId !== null,
    values: {
      file_name: asset.file_name,
      file_url: asset.storage_path,
      file_type: asset.mime_type ?? "image/jpeg",
      file_size_bytes: asset.size_bytes,
      tags: normaliseTags(asset.tags),
    },
  });
}

interface PostUsingAsset {
  content_item_id: string;
  content_items: { status: string; deleted_at: string | null } | null;
}

/** Every post of this brand that uses the picture, with what state it is in. */
async function postsUsing(
  supabase: SupabaseClient,
  accountId: string,
  assetId: string,
): Promise<PostUsingAsset[]> {
  const columns = "content_item_id, content_items!inner(account_id, status, deleted_at)";
  const variants = await supabase
    .from("content_variants")
    .select(columns)
    .eq("content_items.account_id", accountId)
    .contains("media_ids", [assetId])
    .returns<PostUsingAsset[]>();
  if (variants.error) {
    throw variants.error;
  }
  const attachments = await supabase
    .from("content_media_attachments")
    .select(columns)
    .eq("content_items.account_id", accountId)
    .eq("media_id", assetId)
    .returns<PostUsingAsset[]>();
  if (attachments.error) {
    throw attachments.error;
  }
  return [...(variants.data ?? []), ...(attachments.data ?? [])];
}

/**
 * The posts using the picture that may still be changed, each claimed so the
 * sender cannot take one in between.
 */
async function claimPostsUsing({
  supabase,
  accountId,
  assetId,
}: {
  supabase: SupabaseClient;
  accountId: string;
  assetId: string;
}): Promise<Set<string>> {
  const posts = new Map(
    (await postsUsing(supabase, accountId, assetId)).map((row) => [row.content_item_id, row.content_items]),
  );
  const sent = await postIdsWithSentJobs(supabase, Array.from(posts.keys()), accountId);
  const claimed = new Set<string>();

  for (const [contentId, post] of posts) {
    if (!post || sent.has(contentId)) continue;
    const jobs = await readPublishJobs(supabase, contentId);
    // Trash is judged as if restored: it can come back, and must have the new picture.
    if (assertEditable({ ...post, deleted_at: null, jobs })) continue;
    // Nothing sends a post in Trash, so there is nothing to claim it from.
    if (post.deleted_at) {
      claimed.add(contentId);
      continue;
    }
    if (await claimForEdit(supabase, accountId, contentId)) claimed.add(contentId);
  }
  return claimed;
}

async function replaceContentVariantMediaIds({
  supabase,
  accountId,
  oldAssetId,
  newAssetId,
  editable,
}: {
  supabase: SupabaseClient;
  accountId: string;
  oldAssetId: string;
  newAssetId: string;
  editable: Set<string>;
}): Promise<number> {
  const { data, error } = await supabase
    .from("content_variants")
    .select("id, content_item_id, media_ids, content_items!inner(account_id)")
    .eq("content_items.account_id", accountId)
    .contains("media_ids", [oldAssetId])
    .returns<ContentVariantMediaRow[]>();

  if (error) {
    throw error;
  }

  let updated = 0;
  for (const variant of data ?? []) {
    if (!editable.has(variant.content_item_id)) {
      continue;
    }
    const mediaIds = variant.media_ids ?? [];
    const nextMediaIds = replaceMediaIdList(mediaIds, oldAssetId, newAssetId);
    if (nextMediaIds === mediaIds) {
      continue;
    }

    await runMutation(
      supabase
        .from("content_variants")
        .update({ media_ids: nextMediaIds })
        .eq("id", variant.id),
    );
    updated += 1;
  }

  return updated;
}

async function replaceContentMediaAttachments({
  supabase,
  accountId,
  oldAssetId,
  newAssetId,
  editable,
}: {
  supabase: SupabaseClient;
  accountId: string;
  oldAssetId: string;
  newAssetId: string;
  editable: Set<string>;
}): Promise<{ updated: number; deduped: number }> {
  const { data, error } = await supabase
    .from("content_media_attachments")
    .select("id, content_item_id, content_items!inner(account_id)")
    .eq("media_id", oldAssetId)
    .eq("content_items.account_id", accountId)
    .returns<AttachmentRow[]>();

  if (error) {
    throw error;
  }

  const oldRows = (data ?? []).filter((row) => editable.has(row.content_item_id));
  if (!oldRows.length) {
    return { updated: 0, deduped: 0 };
  }

  const contentItemIds = Array.from(new Set(oldRows.map((row) => row.content_item_id)));

  // Content items that already have the new asset attached: re-pointing the old
  // row would violate UNIQUE (content_item_id, media_id), so remove those old
  // rows instead of updating them. This is the collision that previously threw
  // mid-sequence and left posts half-migrated.
  const { data: existingNew, error: existingError } = await supabase
    .from("content_media_attachments")
    .select("content_item_id")
    .eq("media_id", newAssetId)
    .in("content_item_id", contentItemIds)
    .returns<{ content_item_id: string }[]>();

  if (existingError) {
    throw existingError;
  }

  const collidingItemIds = new Set((existingNew ?? []).map((row) => row.content_item_id));
  const idsToDelete = oldRows.filter((row) => collidingItemIds.has(row.content_item_id)).map((row) => row.id);
  const idsToUpdate = oldRows.filter((row) => !collidingItemIds.has(row.content_item_id)).map((row) => row.id);

  if (idsToDelete.length) {
    await runMutation(
      supabase
        .from("content_media_attachments")
        .delete()
        .in("id", idsToDelete),
    );
  }

  if (idsToUpdate.length) {
    await runMutation(
      supabase
        .from("content_media_attachments")
        .update({ media_id: newAssetId })
        .in("id", idsToUpdate),
    );
  }

  return { updated: idsToUpdate.length, deduped: idsToDelete.length };
}

/** Posts still to go out that use the old picture. Sent ones keep it, rightly. */
async function countRemainingPlannedPostReferences({
  supabase,
  accountId,
  oldAssetId,
}: {
  supabase: SupabaseClient;
  accountId: string;
  oldAssetId: string;
}): Promise<number> {
  const rows = await postsUsing(supabase, accountId, oldAssetId);
  return rows.filter(
    (row) => !row.content_items?.deleted_at && !["posted", "published"].includes(row.content_items?.status ?? ""),
  ).length;
}

async function replaceMetaCampaignMediaReferences({
  supabase,
  accountId,
  oldAssetId,
  newAssetId,
}: {
  supabase: SupabaseClient;
  accountId: string;
  oldAssetId: string;
  newAssetId: string;
}): Promise<{ adSets: number; ads: number }> {
  const { data: campaignRows, error: campaignError } = await supabase
    .from("meta_campaigns")
    .select("id")
    .eq("account_id", accountId)
    .returns<IdRow[]>();

  if (campaignError) {
    throw campaignError;
  }

  const campaignIds = (campaignRows ?? []).map((row) => row.id);
  if (!campaignIds.length) {
    return { adSets: 0, ads: 0 };
  }

  const { data: adSetRows, error: adSetError } = await supabase
    .from("ad_sets")
    .select("id")
    .in("campaign_id", campaignIds)
    .returns<IdRow[]>();

  if (adSetError) {
    throw adSetError;
  }

  const adSets = await runMutationReturningCount(
    supabase
      .from("ad_sets")
      .update({ adset_media_asset_id: newAssetId, adset_image_url: null })
      .in("campaign_id", campaignIds)
      .eq("adset_media_asset_id", oldAssetId)
      .select("id"),
  );

  const adSetIds = (adSetRows ?? []).map((row) => row.id);
  if (!adSetIds.length) {
    return { adSets, ads: 0 };
  }

  const ads = await runMutationReturningCount(
    supabase
      .from("ads")
      .update({ media_asset_id: newAssetId, preview_url: null })
      .in("adset_id", adSetIds)
      .eq("media_asset_id", oldAssetId)
      .select("id"),
  );

  return { adSets, ads };
}

function replaceMediaIdList(mediaIds: string[], oldAssetId: string, newAssetId: string) {
  let changed = false;
  const next: string[] = [];

  for (const mediaId of mediaIds) {
    const replacement = mediaId === oldAssetId ? newAssetId : mediaId;
    if (replacement !== mediaId) {
      changed = true;
    }
    if (replacement && !next.includes(replacement)) {
      next.push(replacement);
    }
  }

  return changed ? next : mediaIds;
}

async function runMutation(resultPromise: PromiseLike<{ error?: unknown }>) {
  const { error } = await resultPromise;
  if (error) {
    throw error;
  }
}

async function runMutationReturningCount(
  resultPromise: PromiseLike<{ data?: unknown; error?: unknown }>,
): Promise<number> {
  const { data, error } = await resultPromise;
  if (error) {
    throw error;
  }
  return Array.isArray(data) ? data.length : 0;
}

async function performBulkHide({
  supabase,
  accountId,
  assetIds,
  revalidatePaths = [],
}: {
  supabase: SupabaseClient;
  accountId: string;
  assetIds: string[];
  revalidatePaths?: readonly string[];
}): Promise<HideMediaAssetsResult> {
  const uniqueIds = Array.from(new Set(assetIds.filter((id) => typeof id === "string" && id.trim().length)));

  if (!uniqueIds.length) {
    return { hiddenIds: [], notFound: [] };
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from("media_assets")
    .update({ hidden_at: nowIso })
    .eq("account_id", accountId)
    .in("id", uniqueIds)
    .select("id");

  if (error) {
    throw error;
  }

  const hiddenIds = (data ?? []).map((row) => row.id);
  const hiddenIdSet = new Set(hiddenIds);
  const notFound = uniqueIds.filter((id) => !hiddenIdSet.has(id));

  if (hiddenIds.length && revalidatePaths.length) {
    for (const path of revalidatePaths) {
      revalidatePath(path);
    }
  }

  return { hiddenIds, notFound };
}

async function listAssetIdsByNormalisedTag({
  supabase,
  accountId,
  normalisedTag,
}: {
  supabase: SupabaseClient;
  accountId: string;
  normalisedTag: string;
}): Promise<Set<string>> {
  const assetIds = new Set<string>();
  const pageSize = 200;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from("media_assets")
      .select("id, tags")
      .eq("account_id", accountId)
      .range(from, from + pageSize - 1);

    if (error) {
      throw error;
    }

    if (!data?.length) {
      break;
    }

    for (const row of data as Array<{ id: string; tags: string[] | null }>) {
      const tags = row.tags ?? [];
      if (tags.some((storedTag) => normaliseTag(storedTag) === normalisedTag)) {
        assetIds.add(row.id);
      }
    }

    if (data.length < pageSize) {
      break;
    }
    from += pageSize;
  }

  return assetIds;
}

async function performBulkDeletion({
  supabase,
  accountId,
  assetIds,
  revalidatePaths = [],
}: {
  supabase: SupabaseClient;
  accountId: string;
  assetIds: string[];
  revalidatePaths?: readonly string[];
}): Promise<BulkDeleteMediaAssetsResult> {
  const uniqueIds = Array.from(new Set(assetIds.filter((id) => typeof id === "string" && id.trim().length)));

  const summary: BulkDeleteMediaAssetsResult = {
    deleted: [],
    inUse: [],
    hidden: [],
    notFound: [],
    errors: [],
  };

  if (!uniqueIds.length) {
    return summary;
  }

  for (const assetId of uniqueIds) {
    try {
      const result = await deleteAssetRecord({ supabase, accountId, assetId });
      if (result.status === "deleted") {
        summary.deleted.push({ assetId: result.assetId, fileName: result.fileName });
      } else if (result.status === "hidden") {
        summary.hidden.push({ assetId: result.assetId, fileName: result.fileName });
      } else if (result.status === "in_use") {
        summary.inUse.push({ assetId: result.assetId, reason: result.reason, fileName: result.fileName });
      } else if (result.status === "check_failed") {
        summary.errors.push({
          assetId,
          message: "We could not check whether this image is in use, so it was not deleted. Please try again.",
        });
      } else {
        summary.notFound.push(result.assetId);
      }
    } catch (error) {
      unstable_rethrow(error);
      console.error(`[library] delete failed for ${assetId}`, error);
      summary.errors.push({
        assetId,
        message: ownerMessage(error, "This image could not be deleted. Please try again."),
      });
    }
  }

  if ((summary.deleted.length || summary.hidden.length) && revalidatePaths.length) {
    for (const path of revalidatePaths) {
      revalidatePath(path);
    }
  }

  return summary;
}

async function deleteAssetRecord({
  supabase,
  accountId,
  assetId,
}: {
  supabase: SupabaseClient;
  accountId: string;
  assetId: string;
}): Promise<DeleteMediaAssetAttempt> {
  const { data: assetRow, error: fetchError } = await supabase
    .from("media_assets")
    .select("id, account_id, storage_path, derived_variants, file_name")
    .eq("id", assetId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (fetchError) {
    throw fetchError;
  }

  if (!assetRow) {
    return { status: "not_found", assetId };
  }

  const fileName = assetRow.file_name ?? undefined;

  let use;
  try {
    use = await findAssetUse(supabase, accountId, assetId);
  } catch (error) {
    console.error(`[library] in use check failed for ${assetId}`, error);
    return { status: "check_failed", assetId, fileName };
  }

  if (use.state === "in_use") {
    return { status: "in_use", reason: use.reason, assetId, fileName };
  }

  if (use.state === "sent_only") {
    const { error: hideError } = await supabase
      .from("media_assets")
      .update({ hidden_at: new Date().toISOString() })
      .eq("id", assetId)
      .eq("account_id", accountId);
    if (hideError) {
      throw hideError;
    }
    return { status: "hidden", assetId, fileName };
  }

  const storagePaths = new Set<string>();
  const primaryPath = normaliseStoragePath(assetRow.storage_path);
  if (primaryPath) {
    storagePaths.add(primaryPath);
  }

  const derived = (assetRow.derived_variants ?? {}) as Record<string, string>;
  for (const variantPath of Object.values(derived)) {
    const normalised = normaliseStoragePath(variantPath);
    if (normalised) {
      storagePaths.add(normalised);
    }
  }

  // The rows first: if the database refuses, the files are still there.
  const { error: deleteError } = await supabase
    .from("media_assets")
    .delete()
    .eq("id", assetId)
    .eq("account_id", accountId);
  if (deleteError) {
    throw deleteError;
  }
  const { error: libraryError } = await supabase
    .from("media_library")
    .delete()
    .eq("id", assetId)
    .eq("account_id", accountId);
  if (libraryError) {
    console.error(`[library] failed to delete the library copy of ${assetId}`, libraryError);
  }

  if (storagePaths.size) {
    const { error: storageError } = await supabase.storage
      .from(MEDIA_BUCKET)
      .remove(Array.from(storagePaths));
    if (storageError) {
      // Left over files are harmless; the picture is already gone from the app.
      console.error(`[library] failed to delete storage objects for ${assetId}`, storageError);
    }
  }
  // A public page may have been showing it.
  expireLinkPage(accountId);

  return { status: "deleted", assetId, fileName };
}

function sanitiseFileName(fileName: string, fallbackId: string) {
  const cleaned = fileName
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    // Finalising refuses ".." in a path, so never issue one.
    .replace(/\.{2,}/g, ".")
    .replace(/^-+|-+$/g, "");
  return cleaned && cleaned !== "." ? cleaned : `${fallbackId}`;
}

function deriveMediaType(mime: string): MediaType {
  return mime.startsWith("video") ? "video" : "image";
}

/**
 * Sign a preview URL for a single asset. `placement` defaults to "feed" so every
 * existing caller is unaffected; pass "story" to get the 1080x1920 crop first.
 */
export async function fetchMediaAssetPreviewUrl(
  assetId: string,
  placement: PreviewPlacement = "feed",
): Promise<string | null> {
  const { supabase, accountId } = await requireAuthContext();

  const { data: asset, error } = await supabase
    .from("media_assets")
    .select("storage_path, derived_variants, aspect_class")
    .eq("id", assetId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!asset) {
    return null;
  }

  const { url } = await signPreviewFromCandidates(
    supabase,
    resolvePreviewCandidates({
      storagePath: asset.storage_path,
      derivedVariants: asset.derived_variants ?? {},
      aspectClass: asset.aspect_class,
      placement,
    }),
  );

  return url ?? null;
}

export async function fetchMediaAssetOriginalUrl(assetId: string) {
  const { supabase, accountId } = await requireAuthContext();

  const { data: asset, error } = await supabase
    .from("media_assets")
    .select("storage_path, derived_variants")
    .eq("id", assetId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!asset) {
    return null;
  }

  const derived = asset.derived_variants ?? {};
  const originalPath = normaliseStoragePath(
    typeof derived.original === "string" && derived.original.length ? derived.original : asset.storage_path,
  );

  if (!originalPath) {
    return null;
  }

  try {
    return (await signMediaPaths(supabase, [originalPath])).get(originalPath) ?? null;
  } catch (error) {
    console.error("[library] failed to sign original asset", { assetId, error });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Backfill: classify aspect_class for existing images from their binary headers
// ---------------------------------------------------------------------------

function parseImageDimensions(buf: Uint8Array): { width: number; height: number } | null {
  // PNG: 8-byte signature, then IHDR — width at bytes 16-19, height at 20-23
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  ) {
    const view = new DataView(buf.buffer, buf.byteOffset);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // JPEG: scan for SOF0/SOF1/SOF2 markers
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 8) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return { height: (buf[i + 5] << 8) | buf[i + 6], width: (buf[i + 7] << 8) | buf[i + 8] };
      }
      if (marker === 0xd9 || marker === 0xda) break;
      i += 2 + ((buf[i + 2] << 8) | buf[i + 3]);
    }
  }
  return null;
}

function deriveAspectClass(width: number, height: number): "square" | "story" | "landscape" {
  const r = width / height;
  if (r < 0.7) return "story";
  if (r > 1.3) return "landscape";
  return "square";
}

export async function backfillMediaAspectClass(): Promise<{ updated: number; failed: number }> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  const assets = await mustRead(
    supabase
      .from("media_assets")
      .select("id, storage_path")
      .eq("account_id", accountId)
      .eq("media_type", "image")
      .eq("processed_status", "ready"),
    'the pictures to measure',
  );

  if (!assets?.length) return { updated: 0, failed: 0 };

  let updated = 0;
  let failed = 0;

  for (const asset of assets) {
    try {
      const { data: signed, error: signError } = await supabase.storage
        .from(MEDIA_BUCKET)
        .createSignedUrl(asset.storage_path, 60);

      if (signError || !signed?.signedUrl) { failed++; continue; }

      const res = await fetch(signed.signedUrl);
      if (!res.ok) { failed++; continue; }

      const buf = new Uint8Array(await res.arrayBuffer());
      const dims = parseImageDimensions(buf);
      const aspectClass = dims ? deriveAspectClass(dims.width, dims.height) : "square";

      await supabase
        .from("media_assets")
        .update({ aspect_class: aspectClass })
        .eq("id", asset.id)
        .eq("account_id", accountId);

      updated++;
    } catch {
      failed++;
    }
  }

  revalidatePath("/library");
  revalidatePath("/create");

  return { updated, failed };
}

/** Pictures hidden from the library, newest first. */
export async function listHiddenMediaAssets(): Promise<MediaAssetSummary[]> {
  await requireAuthContext();
  return listMediaAssets({
    hiddenOnly: true,
    excludeTags: ["Tournament"],
    excludeStoragePathPrefixes: ["tournaments/"],
    limit: 250,
  });
}

export async function unhideMediaAssets(input: { assetIds: string[] }): Promise<{ shownIds: string[] }> {
  const { accountId } = await requireAuthContext();
  const supabase = createServiceSupabaseClient();
  const assetIds = Array.from(new Set(input.assetIds.filter(Boolean)));
  if (!assetIds.length) {
    return { shownIds: [] };
  }

  const { data, error } = await supabase
    .from("media_assets")
    .update({ hidden_at: null })
    .eq("account_id", accountId)
    .in("id", assetIds)
    .select("id");
  if (error) {
    throw error;
  }

  const shownIds = (data ?? []).map((row) => row.id as string);
  for (const path of REVALIDATE_PATHS) {
    revalidatePath(path);
  }
  return { shownIds };
}
