import { requireAuthContext } from "@/lib/auth/server";
import { MEDIA_BUCKET } from "@/lib/constants";
import { signMediaPaths } from "@/lib/library/sign";
import { normaliseTag, normaliseTags } from "@/lib/library/tags";
import { SYSTEM_MEDIA_TAGS } from "@/lib/library/system-tags";
import { isSchemaMissingError } from "@/lib/supabase/errors";
import { mustCount, mustRead, mustReadAll } from "@/lib/supabase/read";

/** Default cap on how many library assets a single list call returns. */
const DEFAULT_MEDIA_LIBRARY_LIMIT = 100;
export interface MediaAssetSummary {
  id: string;
  fileName: string;
  mediaType: "image" | "video";
  tags: string[];
  uploadedAt: string;
  sizeBytes?: number;
  storagePath: string;
  processedStatus: "pending" | "processing" | "ready" | "failed" | "skipped";
  processedAt?: string;
  derivedVariants: Record<string, string>;
  aspectClass: "square" | "story" | "landscape";
  previewUrl?: string;
  /**
   * Signed URL for the 1080x1920 story crop, when one exists. The wizard needs
   * this to preview a story overlay against the image that will actually
   * publish: previewUrl resolves with feed ordering, which hoists the original
   * upload ahead of every derivative.
   */
  storyPreviewUrl?: string;
  /** Signed URL for the small picture grids and tiles use. Older uploads have none. */
  thumbnailUrl?: string;
  previewShape: "square" | "story";
}

type MediaAssetRow = {
  id: string;
  file_name: string;
  media_type: "image" | "video";
  tags: string[] | null;
  uploaded_at: string;
  size_bytes: number | null;
  storage_path: string;
  processed_status: "pending" | "processing" | "ready" | "failed" | "skipped" | null;
  processed_at: string | null;
  derived_variants: Record<string, string> | null;
  aspect_class: "square" | "story" | "landscape" | null;
};

type SigningClient = Parameters<typeof signMediaPaths>[0];

interface ListMediaAssetsOptions {
  excludeTags?: string[];
  includeSystemAssets?: boolean;
  /** Account-owned asset ids that must be included even if hidden or outside the newest-page limit. */
  includeAssetIds?: string[];
  /** Storage path prefixes to exclude (uses SQL LIKE with trailing %) */
  excludeStoragePathPrefixes?: string[];
  /**
   * Max assets to return (newest first). Defaults to {@link DEFAULT_MEDIA_LIBRARY_LIMIT}.
   * Surfaces that let a user pick from a large library (e.g. the create wizard)
   * can raise this so older selections stay resolvable.
   */
  limit?: number;
  /** Only the pictures that have been hidden, instead of only the shown ones. */
  hiddenOnly?: boolean;
}

export async function listMediaAssets(
  options: ListMediaAssetsOptions = {},
): Promise<MediaAssetSummary[]> {
  const { supabase, accountId } = await requireAuthContext();

  try {
    let query = supabase
      .from("media_assets")
      .select(
        "id, file_name, media_type, tags, uploaded_at, size_bytes, storage_path, processed_status, processed_at, derived_variants, aspect_class",
      )
      .eq("account_id", accountId)
      .not("storage_path", "like", "tournaments/%/base/%");
    query = options.hiddenOnly ? query.not("hidden_at", "is", null) : query.is("hidden_at", null);

    const excludeTags = options.includeSystemAssets
      ? options.excludeTags ?? []
      : Array.from(new Set([...(options.excludeTags ?? []), ...SYSTEM_MEDIA_TAGS]));

    if (excludeTags.length) {
      for (const tag of excludeTags) {
        query = query.not("tags", "cs", `{${tag}}`);
      }
      if (excludeTags.includes("Tournament")) {
        query = query.not("storage_path", "like", "tournaments/%");
      }
    }

    if (options.excludeStoragePathPrefixes?.length) {
      for (const prefix of options.excludeStoragePathPrefixes) {
        query = query.not("storage_path", "like", `${prefix}%`);
      }
    }

    const { data, error } = await query
      .order("uploaded_at", { ascending: false })
      .limit(options.limit ?? DEFAULT_MEDIA_LIBRARY_LIMIT)
      .returns<MediaAssetRow[]>();

    if (error) {
      if (isSchemaMissingError(error)) {
        return [];
      }
      throw error;
    }

    let rows = data ?? [];
    const includeAssetIds = Array.from(new Set((options.includeAssetIds ?? []).filter(Boolean)));
    const returnedIds = new Set(rows.map((row) => row.id));
    const missingIncludeIds = includeAssetIds.filter((id) => !returnedIds.has(id));

    if (missingIncludeIds.length) {
      const { data: includedRows, error: includedError } = await supabase
        .from("media_assets")
        .select(
          "id, file_name, media_type, tags, uploaded_at, size_bytes, storage_path, processed_status, processed_at, derived_variants, aspect_class",
        )
        .eq("account_id", accountId)
        .in("id", missingIncludeIds)
        .returns<MediaAssetRow[]>();

      if (includedError) {
        if (isSchemaMissingError(includedError)) {
          return [];
        }
        throw includedError;
      }

      rows = [...rows, ...(includedRows ?? [])];
    }

    return await toSummaries(supabase, rows);
  } catch (error) {
    if (isSchemaMissingError(error)) {
      return [];
    }
    throw error;
  }
}

/** Rows as the screens use them, with every picture link signed in one request. */
async function toSummaries(supabase: SigningClient, rows: MediaAssetRow[]): Promise<MediaAssetSummary[]> {
  if (!rows.length) return [];

  const planned = rows.map((row) => ({
    row,
    candidates: resolvePreviewCandidates({
      storagePath: row.storage_path,
      derivedVariants: row.derived_variants ?? {},
      aspectClass: (row.aspect_class ?? "square") as MediaAssetSummary["aspectClass"],
      placement: "feed",
    }),
    // Resolve the story preview from the actual story derivative, never from a
    // candidate's shape: shape marks a portrait-looking original as "story"
    // too, and the publish worker requires derived_variants.story specifically.
    // Undefined when there is no derivative, because a square or portrait
    // original is not a 1080x1920 crop.
    storyPath: resolveStoryDerivativePath(row.derived_variants),
    thumbnailPath: resolveThumbnailPath(row.derived_variants),
  }));

  let signed = new Map<string, string>();
  try {
    signed = await signMediaPaths(
      supabase,
      planned.flatMap(({ candidates, storyPath, thumbnailPath }) => [
        ...candidates.map((candidate) => candidate.path),
        ...(storyPath ? [storyPath] : []),
        ...(thumbnailPath ? [thumbnailPath] : []),
      ]),
    );
  } catch (error) {
    console.error("[library] failed to sign media previews", error);
  }

  return planned.map(({ row, candidates, storyPath, thumbnailPath }) => {
    const preview = candidates.find((candidate) => signed.has(candidate.path));
    return {
      id: row.id,
      fileName: row.file_name,
      mediaType: row.media_type,
      tags: normaliseTags(row.tags),
      uploadedAt: row.uploaded_at,
      sizeBytes: row.size_bytes ?? undefined,
      storagePath: row.storage_path,
      processedStatus: (row.processed_status ?? "pending") as MediaAssetSummary["processedStatus"],
      processedAt: row.processed_at ?? undefined,
      derivedVariants: row.derived_variants ?? {},
      aspectClass: (row.aspect_class ?? "square") as MediaAssetSummary["aspectClass"],
      previewUrl: preview ? signed.get(preview.path) : undefined,
      previewShape: preview?.shape ?? "square",
      storyPreviewUrl: storyPath ? signed.get(storyPath) : undefined,
      thumbnailUrl: thumbnailPath ? signed.get(thumbnailPath) : undefined,
    } satisfies MediaAssetSummary;
  });
}

/* -------------------------------------------------------------------------- */
/*  The whole library, a page at a time                                       */
/* -------------------------------------------------------------------------- */

export interface MediaFilter {
  type?: "image" | "video";
  /** Pictures carrying any of these. */
  tags?: string[];
  /** Never pictures carrying any of these. */
  excludeTags?: string[];
  /** Square pictures only. One with no shape recorded counts as square. */
  shape?: "square";
}

/** Where the next page starts: the oldest time shown, and the pictures already shown at that time. */
export interface MediaCursor {
  before: string;
  seen: string[];
}

export interface MediaPage {
  items: MediaAssetSummary[];
  /** How many pictures match the filter, on every page. */
  total: number;
  nextCursor: MediaCursor | null;
  /** Every tag in the library, on the first page only. */
  availableTags?: string[];
}

export const MEDIA_PAGE_SIZE = 60;

const SUMMARY_COLUMNS =
  "id, file_name, media_type, tags, uploaded_at, size_bytes, storage_path, processed_status, processed_at, derived_variants, aspect_class";

/**
 * One page of the library and its pickers, newest first: shown pictures only,
 * without the ones the app makes for itself. A failed read throws.
 */
export async function listMediaPage({
  filter = {},
  cursor = null,
  limit = MEDIA_PAGE_SIZE,
}: {
  filter?: MediaFilter;
  cursor?: MediaCursor | null;
  limit?: number;
} = {}): Promise<MediaPage> {
  const { supabase, accountId } = await requireAuthContext();

  const visible = (columns: string, options?: { count: "exact"; head: boolean }) => {
    let query = supabase
      .from("media_assets")
      .select(columns, options)
      .eq("account_id", accountId)
      .is("hidden_at", null)
      .not("storage_path", "like", "tournaments/%");
    for (const tag of SYSTEM_MEDIA_TAGS) {
      query = query.not("tags", "cs", `{${tag}}`);
    }
    for (const tag of filter.excludeTags ?? []) {
      query = query.not("tags", "cs", `{${tag}}`);
    }
    if (filter.shape === "square") query = query.or("aspect_class.eq.square,aspect_class.is.null");
    return query;
  };

  // Older tags were stored as typed ("#Roast"), so the filter has to name every
  // stored spelling of what was asked for. That needs the tags of every picture.
  const wantedTags = normaliseTags(filter.tags);
  let storedSpellings: Map<string, Set<string>> | null = null;
  if (!cursor || wantedTags.length) {
    const rows = await mustReadAll<{ tags: string[] | null }>(
      (from, to) =>
        visible("tags")
          .order("id", { ascending: true })
          .range(from, to)
          .returns<Array<{ tags: string[] | null }>>(),
      "the picture tags",
    );
    storedSpellings = new Map();
    for (const tag of rows.flatMap((row) => row.tags ?? [])) {
      const key = normaliseTag(tag);
      if (!key) continue;
      storedSpellings.set(key, (storedSpellings.get(key) ?? new Set()).add(tag));
    }
  }
  const availableTags =
    !cursor && storedSpellings
      ? [...storedSpellings.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      : undefined;

  let tagValues: string[] | null = null;
  if (wantedTags.length) {
    tagValues = wantedTags.flatMap((tag) => [...(storedSpellings?.get(tag) ?? [])]);
    if (!tagValues.length) return { items: [], total: 0, nextCursor: null, availableTags };
  }

  const filtered = (columns: string, options?: { count: "exact"; head: boolean }) => {
    let query = visible(columns, options);
    if (filter.type) query = query.eq("media_type", filter.type);
    // Quoted where a tag holds a character that would split the list.
    if (tagValues) {
      query = query.overlaps(
        "tags",
        tagValues.map((tag) => (/[,{}"\\]/.test(tag) ? `"${tag.replace(/["\\]/g, "\\$&")}"` : tag)),
      );
    }
    return query;
  };

  let pageQuery = filtered(SUMMARY_COLUMNS);
  if (cursor) {
    pageQuery = pageQuery.lte("uploaded_at", cursor.before);
    if (cursor.seen.length) pageQuery = pageQuery.not("id", "in", `(${cursor.seen.join(",")})`);
  }
  const [rows, total] = await Promise.all([
    mustRead(
      pageQuery
        .order("uploaded_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1)
        .returns<MediaAssetRow[]>(),
      "the media library",
    ),
    mustCount(filtered("id", { count: "exact", head: true }), "the number of pictures"),
  ]);

  const found = rows ?? [];
  const shown = found.slice(0, limit);
  let nextCursor: MediaCursor | null = null;
  const last = shown.at(-1);
  if (found.length > limit && last) {
    const atLast = shown.filter((row) => row.uploaded_at === last.uploaded_at).map((row) => row.id);
    nextCursor = {
      before: last.uploaded_at,
      seen: cursor?.before === last.uploaded_at ? [...cursor.seen, ...atLast] : atLast,
    };
  }

  return { items: await toSummaries(supabase, shown), total, nextCursor, availableTags };
}

/** The small picture made at upload for grids and tiles, when the picture has one. */
export function resolveThumbnailPath(derivedVariants: Record<string, string> | null | undefined): string | null {
  const path = derivedVariants?.thumb;
  return typeof path === "string" && path.length ? normaliseStoragePath(path) || null : null;
}

const PREVIEW_VARIANT_PRIORITY: Array<{ key: string; shape: "square" | "story" }> = [
  { key: "square", shape: "square" },
  { key: "story", shape: "story" },
  { key: "landscape", shape: "square" },
  { key: "original", shape: "square" },
];

export type PreviewPlacement = "feed" | "story";
export type PreviewInfo = { path: string; shape: "square" | "story" };
export type PreviewCandidate = PreviewInfo;

export function orderPreviewCandidatesForPlacement({
  candidates,
  storagePath,
  placement,
}: {
  candidates: PreviewCandidate[];
  storagePath: string;
  placement?: PreviewPlacement | null;
}): PreviewCandidate[] {
  if (placement === "story") {
    return [
      ...candidates.filter((candidate) => candidate.shape === "story"),
      ...candidates.filter((candidate) => candidate.shape !== "story"),
    ];
  }

  if (placement === "feed") {
    const originalPath = normaliseStoragePath(storagePath);
    return [
      ...candidates.filter((candidate) => candidate.path === originalPath),
      ...candidates.filter((candidate) => candidate.path !== originalPath),
    ];
  }

  return candidates;
}

export function resolvePreviewCandidates({
  storagePath,
  derivedVariants,
  aspectClass,
  placement,
}: {
  storagePath: string;
  derivedVariants: Record<string, string>;
  aspectClass?: MediaAssetSummary["aspectClass"] | null;
  placement?: PreviewPlacement | null;
}): PreviewCandidate[] {
  const candidates: PreviewCandidate[] = [];
  const seen = new Set<string>();
  const originalShape = aspectClass === "story" ? "story" : "square";

  const addCandidate = (path: string | undefined, shape: PreviewCandidate["shape"]) => {
    if (!path) return;
    const normalised = normaliseStoragePath(path);
    if (!normalised || seen.has(normalised)) return;
    seen.add(normalised);
    candidates.push({ path: normalised, shape });
  };

  for (const variant of PREVIEW_VARIANT_PRIORITY) {
    addCandidate(derivedVariants?.[variant.key], variant.key === "original" ? originalShape : variant.shape);
  }

  addCandidate(storagePath, /story|portrait|9x16|9-16/i.test(storagePath) ? "story" : originalShape);

  return orderPreviewCandidatesForPlacement({ candidates, storagePath, placement });
}

export function resolvePreviewInfo({
  storagePath,
  derivedVariants,
}: {
  storagePath: string;
  derivedVariants: Record<string, string>;
}): PreviewInfo | null {
  const [first] = resolvePreviewCandidates({ storagePath, derivedVariants });
  return first ?? null;
}

/**
 * Normalised storage path of the 1080x1920 story crop, or null when the asset
 * has no story derivative. Single source of truth for "does this asset have a
 * story crop", matching the publish worker, which requires
 * derived_variants.story and accepts nothing else in its place.
 */
export function resolveStoryDerivativePath(
  derivedVariants: Record<string, string> | null | undefined,
): string | null {
  const path = derivedVariants?.story;
  if (typeof path !== "string" || !path.length) {
    return null;
  }
  return normaliseStoragePath(path) || null;
}

export function normaliseStoragePath(path: string) {
  if (!path) return path;
  if (path.startsWith(`${MEDIA_BUCKET}/`)) {
    return path.slice(MEDIA_BUCKET.length + 1);
  }
  return path;
}
