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
/** Ids per `in` filter, so a request URL stays short. */
const CHUNK = 100;

type PostRef = { content_items: { status: string } | null };
type Answer = PromiseLike<{ data: unknown; error: unknown }>;
interface Paged {
  order: (column: string, options: { ascending: boolean }) => { range: (from: number, to: number) => Answer };
}

/** Every row a query matches, page by page: one answer stops at 1,000. Throws on a failed read. */
async function rows<T>(query: () => Paged, orderBy = 'id'): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query().order(orderBy, { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw error;
    const page = (data ?? []) as T[];
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

function chunks<T>(items: T[], size = CHUNK): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, at) => items.slice(at * size, (at + 1) * size));
}

/** `rows` for a filter on a long list of ids, a chunk at a time. */
async function rowsFor<T>(ids: string[], query: (chunk: string[]) => Paged, orderBy = 'id', size = CHUNK): Promise<T[]> {
  const all: T[] = [];
  for (const chunk of chunks(ids, size)) all.push(...(await rows<T>(() => query(chunk), orderBy)));
  return all;
}

/**
 * The same question for many pictures, in a few queries. Every id asked about
 * gets an answer. Throws when any read fails, so none of them counts as unused.
 */
export async function findAssetUses(
  supabase: SupabaseClient,
  accountId: string,
  assetIds: string[],
): Promise<Map<string, AssetUse>> {
  const uses = new Map<string, AssetUse>();
  const wanted = [...new Set(assetIds)];
  if (!wanted.length) return uses;

  /** The first reason found wins, in the order asked below. */
  const mark = (assetId: unknown, reason: AssetUseReason): void => {
    if (typeof assetId === 'string' && wanted.includes(assetId) && !uses.has(assetId)) {
      uses.set(assetId, { state: 'in_use', reason });
    }
  };

  const variants = await rowsFor<PostRef & { media_ids: string[] | null }>(wanted, (chunk) =>
    supabase
      .from('content_variants')
      .select('media_ids, content_items!inner(account_id, status)')
      .eq('content_items.account_id', accountId)
      .overlaps('media_ids', chunk),
  );
  const attachments = await rowsFor<PostRef & { media_id: string }>(wanted, (chunk) =>
    supabase
      .from('content_media_attachments')
      .select('media_id, content_items!inner(account_id, status)')
      .eq('content_items.account_id', accountId)
      .in('media_id', chunk),
  );
  // Draft, scheduled, queued, sending and failed posts all still need it, as do
  // posts in Trash, which can be restored.
  const sentOnly = new Set<string>();
  for (const post of [
    ...variants.map((row) => ({ ids: row.media_ids ?? [], status: row.content_items?.status })),
    ...attachments.map((row) => ({ ids: [row.media_id], status: row.content_items?.status })),
  ]) {
    for (const id of post.ids) {
      if (SENT_STATUSES.includes(post.status ?? '')) sentOnly.add(id);
      else mark(id, 'content');
    }
  }

  // Unfinished wizard drafts keep their picks in saved state, so it is searched.
  const drafts = await rows<{ body_draft: unknown }>(() =>
    supabase
      .from('content_items')
      .select('body_draft')
      .eq('account_id', accountId)
      .eq('status', 'draft')
      .is('platform', null),
  );
  for (const draft of drafts) {
    const text = JSON.stringify(draft.body_draft ?? null);
    for (const id of wanted) if (text.includes(id)) mark(id, 'draft');
  }

  const column = async (table: string, name: string, reason: AssetUseReason, orderBy = 'id'): Promise<void> => {
    const found = await rowsFor<Record<string, unknown>>(
      wanted,
      (chunk) => supabase.from(table).select(name).eq('account_id', accountId).in(name, chunk),
      orderBy,
    );
    for (const row of found) mark(row[name], reason);
  };

  await column('campaigns', 'hero_media_id', 'campaign');

  const campaigns = await rows<{ id: string }>(() =>
    supabase.from('meta_campaigns').select('id').eq('account_id', accountId),
  );
  const adSets = await rowsFor<{ id: string; adset_media_asset_id: string | null }>(
    campaigns.map((campaign) => campaign.id),
    (chunk) => supabase.from('ad_sets').select('id, adset_media_asset_id').in('campaign_id', chunk),
  );
  for (const adSet of adSets) mark(adSet.adset_media_asset_id, 'ad');
  const adSetIds = adSets.map((adSet) => adSet.id);
  // Two lists in one request, so each is half the size.
  for (const assetChunk of chunks(wanted, CHUNK / 2)) {
    const ads = await rowsFor<{ media_asset_id: string }>(
      adSetIds,
      (chunk) => supabase.from('ads').select('media_asset_id').in('adset_id', chunk).in('media_asset_id', assetChunk),
      'id',
      CHUNK / 2,
    );
    for (const ad of ads) mark(ad.media_asset_id, 'ad');
  }

  await column('link_in_bio_tiles', 'media_asset_id', 'link_in_bio');
  await column('link_in_bio_profiles', 'hero_media_id', 'link_in_bio', 'account_id');
  await column('tournaments', 'base_image_square_id', 'tournament');
  await column('tournaments', 'base_image_story_id', 'tournament');

  for (const id of wanted) {
    if (!uses.has(id)) uses.set(id, sentOnly.has(id) ? { state: 'sent_only' } : { state: 'unused' });
  }
  return uses;
}

export async function findAssetUse(
  supabase: SupabaseClient,
  accountId: string,
  assetId: string,
): Promise<AssetUse> {
  return (await findAssetUses(supabase, accountId, [assetId])).get(assetId)!;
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
