/**
 * Everywhere a library picture can be in use. Asked before anything is deleted,
 * through the service role, so every read is scoped to the brand. Any read that
 * fails throws: a check that could not run never counts as "not in use".
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type AssetUseReason = 'content' | 'draft' | 'campaign' | 'ad' | 'link_in_bio' | 'tournament';

export type AssetUse =
  /** Nothing has ever pointed at it: safe to delete. */
  | { state: 'unused' }
  /** Something still needs it: it stays. */
  | { state: 'in_use'; reason: AssetUseReason }
  /** Only posts already sent point at it: hide it, so they keep their picture. */
  | { state: 'sent_only' };

const SENT_STATUSES: readonly string[] = ['posted', 'published'];
const PAGE = 1000;

interface PostRef {
  content_items: { status: string } | null;
}

type Answer = PromiseLike<{ data: unknown; error: unknown }>;

async function rows<T>(query: Answer): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

/** Whether any unfinished wizard draft has picked the picture. */
async function inWizardDraft(supabase: SupabaseClient, accountId: string, assetId: string): Promise<boolean> {
  for (let from = 0; ; from += PAGE) {
    const page = await rows<{ body_draft: unknown }>(
      supabase
        .from('content_items')
        .select('body_draft')
        .eq('account_id', accountId)
        .eq('status', 'draft')
        .is('platform', null)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1),
    );
    if (page.some((row) => JSON.stringify(row.body_draft ?? null).includes(assetId))) return true;
    if (page.length < PAGE) return false;
  }
}

async function inAd(supabase: SupabaseClient, accountId: string, assetId: string): Promise<boolean> {
  const campaigns = await rows<{ id: string }>(
    supabase.from('meta_campaigns').select('id').eq('account_id', accountId),
  );
  if (!campaigns.length) return false;
  const adSets = await rows<{ id: string; adset_media_asset_id: string | null }>(
    supabase
      .from('ad_sets')
      .select('id, adset_media_asset_id')
      .in('campaign_id', campaigns.map((campaign) => campaign.id)),
  );
  if (adSets.some((adSet) => adSet.adset_media_asset_id === assetId)) return true;
  if (!adSets.length) return false;
  const ads = await rows<{ id: string }>(
    supabase
      .from('ads')
      .select('id')
      .in('adset_id', adSets.map((adSet) => adSet.id))
      .eq('media_asset_id', assetId)
      .limit(1),
  );
  return ads.length > 0;
}

export async function findAssetUse(
  supabase: SupabaseClient,
  accountId: string,
  assetId: string,
): Promise<AssetUse> {
  const [variants, attachments] = await Promise.all([
    rows<PostRef>(
      supabase
        .from('content_variants')
        .select('content_items!inner(account_id, status)')
        .eq('content_items.account_id', accountId)
        .contains('media_ids', [assetId]),
    ),
    rows<PostRef>(
      supabase
        .from('content_media_attachments')
        .select('content_items!inner(account_id, status)')
        .eq('content_items.account_id', accountId)
        .eq('media_id', assetId),
    ),
  ]);
  const posts = [...variants, ...attachments];
  // Draft, scheduled, queued, sending and failed posts all still need it, as do
  // posts in Trash, which can be restored.
  if (posts.some((post) => !SENT_STATUSES.includes(post.content_items?.status ?? ''))) {
    return { state: 'in_use', reason: 'content' };
  }
  if (await inWizardDraft(supabase, accountId, assetId)) return { state: 'in_use', reason: 'draft' };

  const uses = async (table: string, column: string): Promise<boolean> =>
    (await rows(supabase.from(table).select(column).eq('account_id', accountId).eq(column, assetId).limit(1))).length > 0;

  if (await uses('campaigns', 'hero_media_id')) return { state: 'in_use', reason: 'campaign' };
  if (await inAd(supabase, accountId, assetId)) return { state: 'in_use', reason: 'ad' };
  if ((await uses('link_in_bio_tiles', 'media_asset_id')) || (await uses('link_in_bio_profiles', 'hero_media_id'))) {
    return { state: 'in_use', reason: 'link_in_bio' };
  }
  if ((await uses('tournaments', 'base_image_square_id')) || (await uses('tournaments', 'base_image_story_id'))) {
    return { state: 'in_use', reason: 'tournament' };
  }

  return posts.length ? { state: 'sent_only' } : { state: 'unused' };
}

/** What to tell the owner when a picture cannot be deleted. */
export const ASSET_IN_USE_MESSAGES: Record<AssetUseReason, string> = {
  content: 'it is in a post that has not gone out yet (check the planner, Drafts and Trash)',
  draft: 'it is picked in an unfinished draft (see Drafts in the planner)',
  campaign: 'it is the main picture of a campaign',
  ad: 'it is used by a paid ad',
  link_in_bio: 'it is on your link in bio page',
  tournament: 'it is a tournament base picture',
};

export const HIDDEN_NOT_DELETED_MESSAGE =
  'This image is in a post that has been sent, so it was hidden instead of deleted. The post keeps its picture.';
