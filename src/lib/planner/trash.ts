/**
 * The posts behind the Trash and Drafts screens. Both read through the service
 * role, so every query carries the brand's account_id. A failed read throws:
 * the screens say so and never show an empty list in its place.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { postIdsWithSentJobs } from '@/lib/content/sent-posts';
import { trashPurgedFrom } from '@/lib/content/trash-retention';
import { resolveThumbnails } from '@/lib/media/resolve-thumbnails';
import { PLATFORM_LABELS } from '@/lib/platforms/registry';

/** Most rows one screen shows. Anything older appears as newer ones leave. */
export const LIST_LIMIT = 200;

export interface TrashItem {
  id: string;
  title: string;
  /** Null for a draft from the create screen that never reached a platform. */
  platform: string | null;
  platformLabel: string | null;
  placement: 'feed' | 'story';
  plannedFor: string | null;
  removedAt: string;
  /** The last day it can be restored, for a post that will be removed for good. */
  keptUntil: string | null;
  /** It went out, or may have: never removed for good. */
  sent: boolean;
  imageUrl: string | null;
}

export interface DraftItem {
  id: string;
  title: string;
  /** Saved from the create screen and resumed there; otherwise a post to open. */
  unfinished: boolean;
  platformLabel: string | null;
  plannedFor: string | null;
  savedAt: string;
  imageUrl: string | null;
}

interface Row {
  id: string;
  status: string;
  title: string | null;
  platform: string | null;
  placement: 'feed' | 'story' | null;
  scheduled_for: string | null;
  deleted_at: string | null;
  updated_at: string;
  body_draft: Record<string, unknown> | null;
  prompt_context: { brief?: { title?: unknown } } | null;
  campaigns: { name: string | null } | Array<{ name: string | null }> | null;
  content_variants: { body: string | null } | Array<{ body: string | null }> | null;
}

const COLUMNS =
  'id, status, title, platform, placement, scheduled_for, deleted_at, updated_at, body_draft, prompt_context, campaigns(name), content_variants(body)';

const SENT_STATUSES = ['posted', 'published', 'publishing'];

function first<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function firstLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.split('\n').map((line) => line.trim()).find(Boolean) ?? null;
}

/** The name the owner gave it, else the campaign, else the start of the caption. */
function titleOf(row: Row): string {
  const draft = (row.body_draft ?? {}) as { brief?: { title?: unknown }; title?: unknown };
  return (
    firstLine(draft.brief?.title) ??
    firstLine(draft.title) ??
    firstLine(row.prompt_context?.brief?.title) ??
    firstLine(row.title) ??
    firstLine(first(row.campaigns)?.name) ??
    firstLine(first(row.content_variants)?.body)?.slice(0, 80) ??
    'Untitled post'
  );
}

function platformLabel(platform: string | null): string | null {
  return platform ? (PLATFORM_LABELS as Record<string, string>)[platform] ?? platform : null;
}

function thumbnailsFor(accountId: string, rows: Row[]): Promise<Map<string, string>> {
  return resolveThumbnails(
    rows.map((row) => row.id),
    { accountId, placementByContentId: new Map(rows.map((row) => [row.id, row.placement ?? 'feed'])) },
  );
}

export async function loadTrash(
  supabase: SupabaseClient,
  accountId: string,
): Promise<{ items: TrashItem[]; truncated: boolean }> {
  const { data, error } = await supabase
    .from('content_items')
    .select(COLUMNS)
    .eq('account_id', accountId)
    .not('deleted_at', 'is', null)
    .order('deleted_at', { ascending: false })
    .limit(LIST_LIMIT + 1)
    .returns<Row[]>();
  if (error) throw error;

  const rows = (data ?? []).slice(0, LIST_LIMIT);
  const sentByJob = await postIdsWithSentJobs(supabase, rows.map((row) => row.id), accountId);
  const images = await thumbnailsFor(accountId, rows);

  const items = rows.map((row): TrashItem => {
    const sent = SENT_STATUSES.includes(row.status) || sentByJob.has(row.id);
    const removedAt = row.deleted_at as string;
    return {
      id: row.id,
      title: titleOf(row),
      platform: row.platform,
      platformLabel: platformLabel(row.platform),
      placement: row.placement ?? 'feed',
      plannedFor: row.scheduled_for,
      removedAt,
      keptUntil: sent ? null : trashPurgedFrom(removedAt),
      sent,
      imageUrl: images.get(row.id) ?? null,
    };
  });

  return { items, truncated: (data ?? []).length > LIST_LIMIT };
}

/**
 * Every draft that is not on the calendar: unfinished ones from the create
 * screen (no platform yet) and posts still waiting for a time.
 */
export async function loadDrafts(
  supabase: SupabaseClient,
  accountId: string,
): Promise<{ items: DraftItem[]; truncated: boolean }> {
  const { data, error } = await supabase
    .from('content_items')
    .select(COLUMNS)
    .eq('account_id', accountId)
    .eq('status', 'draft')
    .is('deleted_at', null)
    .or('platform.is.null,scheduled_for.is.null')
    .order('updated_at', { ascending: false })
    .limit(LIST_LIMIT + 1)
    .returns<Row[]>();
  if (error) throw error;

  const rows = (data ?? []).slice(0, LIST_LIMIT);
  const images = await thumbnailsFor(accountId, rows);

  const items = rows.map((row): DraftItem => ({
    id: row.id,
    title: titleOf(row),
    unfinished: row.platform === null,
    platformLabel: platformLabel(row.platform),
    plannedFor: row.scheduled_for,
    savedAt: row.updated_at,
    imageUrl: images.get(row.id) ?? null,
  }));

  return { items, truncated: (data ?? []).length > LIST_LIMIT };
}
