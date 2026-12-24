/**
 * Server-side thumbnail resolver for content items.
 *
 * A post's picture is read from where the sender reads it,
 * content_variants.media_ids. A draft that has no wording yet keeps its chosen
 * pictures in body_draft. Links are signed from the media_assets table.
 */

import { resolvePreviewCandidates, resolveThumbnailPath, type PreviewPlacement } from '@/lib/library/data';
import { signMediaPaths } from '@/lib/library/sign';
import { isSchemaMissingError } from '@/lib/supabase/errors';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { tryCreateServiceSupabaseClient } from '@/lib/supabase/service';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('thumbnails');

/** A preview picture is optional, so a failed read is logged and carried past. A table this database lacks is expected. */
function logReadFailure(message: string, error: unknown): void {
  if (!isSchemaMissingError(error)) logger.warn(message, { error: toLoggableError(error).message });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type V1VariantRow = {
  content_item_id: string;
  media_ids: string[] | null;
};

type DraftRow = {
  id: string;
  body_draft: { selectedMediaIds?: unknown } | null;
};

type MediaAssetRow = {
  id: string;
  storage_path: string;
  derived_variants: Record<string, string> | null;
};

type ContentPlacementRow = {
  id: string;
  placement: 'feed' | 'story' | null;
  content_type: string | null;
};

export type ResolveThumbnailsOptions = {
  /**
   * The verified active brand. Media is only signed when it belongs to this
   * brand, even if a content row references another brand's media id.
   */
  accountId: string;
  placementByContentId?:
    | Map<string, PreviewPlacement | null | undefined>
    | Record<string, PreviewPlacement | null | undefined>;
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Resolve signed thumbnail URLs for a set of content items.
 *
 * Signs storage paths via the service-role client.
 *
 * Returns a Map of contentItemId -> signed thumbnail URL.
 * Non-blocking: returns an empty map on any error.
 */
export async function resolveThumbnails(
  contentItemIds: string[],
  options: ResolveThumbnailsOptions,
): Promise<Map<string, string>> {
  if (!contentItemIds.length || !options.accountId) return new Map();

  const service = tryCreateServiceSupabaseClient();
  if (!service) return new Map();

  try {
    const anon = await createServerSupabaseClient();

    // Step 1+2: Resolve primary media asset ID per content item
    const mediaIdByContent = await resolveMediaIds(anon, options.accountId, contentItemIds);
    if (!mediaIdByContent.size) return new Map();

    const placementByContent = normalisePlacementMap(options.placementByContentId);
    const unresolvedPlacements = contentItemIds.filter((id) => !isKnownPlacement(placementByContent.get(id)));
    if (unresolvedPlacements.length) {
      const resolvedPlacements = await resolveContentPlacements(anon, unresolvedPlacements);
      for (const [contentId, placement] of resolvedPlacements) {
        placementByContent.set(contentId, placement);
      }
    }

    // Step 3: Fetch media_assets for storage paths
    const uniqueAssetIds = [...new Set(mediaIdByContent.values())];
    const { data: assetRows, error: assetError } = await service
      .from('media_assets')
      .select('id, storage_path, derived_variants')
      .eq('account_id', options.accountId)
      .in('id', uniqueAssetIds)
      .returns<MediaAssetRow[]>();

    if (assetError) {
      if (isSchemaMissingError(assetError)) return new Map();
      throw assetError;
    }
    if (!assetRows?.length) return new Map();

    // Step 4: Resolve preview candidates per asset
    const assetsById = new Map<string, MediaAssetRow>();
    const uniquePaths = new Set<string>();

    for (const row of assetRows) {
      assetsById.set(row.id, row);
      const candidates = resolvePreviewCandidates({
        storagePath: row.storage_path,
        derivedVariants: row.derived_variants ?? {},
      });
      for (const c of candidates) {
        uniquePaths.add(c.path);
      }
      const thumbnail = resolveThumbnailPath(row.derived_variants);
      if (thumbnail) uniquePaths.add(thumbnail);
    }

    if (!uniquePaths.size) return new Map();

    // Step 5: Batch-sign all candidate paths, reusing links so tiles stay cached
    let urlByPath: Map<string, string>;
    try {
      urlByPath = await signMediaPaths(service, [...uniquePaths]);
    } catch (error) {
      logger.error('could not sign preview pictures', toLoggableError(error));
      return new Map();
    }

    // Step 6: Build contentItemId -> signedUrl map
    const result = new Map<string, string>();
    for (const [contentId, assetId] of mediaIdByContent) {
      const asset = assetsById.get(assetId);
      if (!asset) continue;

      const placement = placementByContent.get(contentId) ?? 'feed';
      const candidates = resolvePreviewCandidates({
        storagePath: asset.storage_path,
        derivedVariants: asset.derived_variants ?? {},
        placement,
      });

      // The small picture for a tile. A story keeps its 9:16 crop.
      const thumbnail = placement === 'story' ? null : resolveThumbnailPath(asset.derived_variants);
      for (const candidate of thumbnail ? [{ path: thumbnail }, ...candidates] : candidates) {
        const url = urlByPath.get(candidate.path);
        if (url) {
          result.set(contentId, url);
          break;
        }
      }
    }

    return result;
  } catch {
    return new Map();
  }
}

function normalisePlacementMap(
  input: ResolveThumbnailsOptions['placementByContentId'],
): Map<string, PreviewPlacement> {
  const result = new Map<string, PreviewPlacement>();
  if (!input) return result;

  const entries = input instanceof Map ? input.entries() : Object.entries(input);
  for (const [contentId, placement] of entries) {
    if (isKnownPlacement(placement)) {
      result.set(contentId, placement);
    }
  }

  return result;
}

function isKnownPlacement(value: unknown): value is PreviewPlacement {
  return value === 'feed' || value === 'story';
}

async function resolveContentPlacements(
  supabase: ReturnType<typeof createServerSupabaseClient> extends Promise<infer T> ? T : never,
  contentItemIds: string[],
): Promise<Map<string, PreviewPlacement>> {
  const placements = new Map<string, PreviewPlacement>();
  if (!contentItemIds.length) return placements;

  try {
    const { data, error } = await supabase
      .from('content_items')
      .select('id, placement, content_type')
      .in('id', contentItemIds)
      .returns<ContentPlacementRow[]>();

    if (error) logReadFailure('could not read post placements for previews', error);
    if (error || !data?.length) return placements;

    for (const row of data) {
      placements.set(
        row.id,
        row.placement === 'story' || row.content_type === 'story' ? 'story' : 'feed',
      );
    }
  } catch (error) {
    // Placement is an enhancement for choosing a preview path; default to feed.
    logger.warn('could not read post placements for previews', { error: toLoggableError(error).message });
  }

  return placements;
}

// ---------------------------------------------------------------------------
// Internal: resolve primary media asset ID per content item
// ---------------------------------------------------------------------------

async function resolveMediaIds(
  supabase: ReturnType<typeof createServerSupabaseClient> extends Promise<infer T> ? T : never,
  accountId: string,
  contentItemIds: string[],
): Promise<Map<string, string>> {
  const mediaIdByContent = new Map<string, string>();

  try {
    const { data, error } = await supabase
      .from('content_variants')
      .select('content_item_id, media_ids')
      .in('content_item_id', contentItemIds)
      .returns<V1VariantRow[]>();

    if (error) logReadFailure('could not read post wording for previews', error);
    for (const row of error ? [] : data ?? []) {
      const firstId = row.media_ids?.find((id) => Boolean(id));
      if (firstId && !mediaIdByContent.has(row.content_item_id)) {
        mediaIdByContent.set(row.content_item_id, firstId);
      }
    }
  } catch (error) {
    logger.warn('could not read post wording for previews', { error: toLoggableError(error).message });
  }

  const unresolved = contentItemIds.filter((id) => !mediaIdByContent.has(id));
  if (!unresolved.length) return mediaIdByContent;

  try {
    const { data, error } = await supabase
      .from('content_items')
      .select('id, body_draft')
      .eq('account_id', accountId)
      .in('id', unresolved)
      .returns<DraftRow[]>();

    if (error) logReadFailure('could not read drafts for previews', error);
    for (const row of error ? [] : data ?? []) {
      const chosen = row.body_draft?.selectedMediaIds;
      if (Array.isArray(chosen) && typeof chosen[0] === 'string') mediaIdByContent.set(row.id, chosen[0]);
    }
  } catch (error) {
    logger.warn('could not read drafts for previews', { error: toLoggableError(error).message });
  }

  return mediaIdByContent;
}
