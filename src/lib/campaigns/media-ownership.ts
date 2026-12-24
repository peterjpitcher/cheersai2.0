import type { SupabaseClient } from '@supabase/supabase-js';

import { OwnerError } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

/** The image ids a campaign payload would store. */
interface CampaignMediaAdSet {
  adset_media_asset_id?: string | null;
  ads: ReadonlyArray<{ media_asset_id?: string | null }>;
}

const logger = createLogger('campaign-media');

const NOT_YOURS = 'One of the chosen images is not in your media library. Choose the image again and retry.';
const COULD_NOT_CHECK = 'We could not check the chosen images, so nothing was saved. Please try again.';

/**
 * Media belongs to the brand: every image a campaign stores must be in that
 * brand's library. Throws an owner-facing message, and throws when the check
 * itself fails. No query is made when the campaign carries no image.
 */
export async function assertCampaignMediaBelongsToBrand(
  supabase: SupabaseClient,
  accountId: string,
  adSets: ReadonlyArray<CampaignMediaAdSet>,
): Promise<void> {
  const ids = new Set<string>();
  for (const adSet of adSets) {
    for (const id of [adSet.adset_media_asset_id, ...adSet.ads.map((ad) => ad.media_asset_id)]) {
      if (id !== null && id !== undefined) ids.add(id);
    }
  }
  if (ids.size === 0) return;

  const { data, error } = await supabase
    .from('media_assets')
    .select('id')
    .eq('account_id', accountId)
    .in('id', [...ids]);

  if (error || !data) {
    logger.error('media ownership check failed', toLoggableError(error));
    throw new OwnerError(COULD_NOT_CHECK);
  }

  const owned = new Set((data as Array<{ id: string }>).map((row) => row.id));
  if ([...ids].some((id) => !owned.has(id))) {
    throw new OwnerError(NOT_YOURS);
  }
}
