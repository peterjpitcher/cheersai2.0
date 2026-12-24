/**
 * Content data access functions for server components and page.tsx files.
 *
 * These are NOT server actions -- they run in Server Components or layouts.
 * Uses the anon-key client (respects RLS). Under multi-brand tenancy, RLS is a
 * membership CEILING (it authorises every brand the user belongs to), so these
 * reads MUST additionally scope to the caller's ACTIVE brand via an explicit
 * account_id filter -- otherwise a multi-brand user would see other brands'
 * content. Callers pass the verified active accountId from the auth context.
 * A blank accountId returns nothing without querying: it means the brand was
 * never resolved (e.g. a signed-out render), and must not reach Postgres.
 */

import { createServerSupabaseClient } from '@/lib/supabase/server';
import type { ContentItem, ContentStatus } from '@/types/content';
import { isCreatablePlatform } from '@/lib/platforms/registry';

// ---------------------------------------------------------------------------
// Mapper: snake_case DB row -> camelCase ContentItem
// ---------------------------------------------------------------------------

/**
 * When a post goes out. `scheduled_for` is the time the planner saves and the
 * publisher follows; `scheduled_at` is a bridge column that is not updated when
 * a post is moved, so it only counts for rows that have no `scheduled_for`.
 */
function readScheduledAt(row: Record<string, unknown>): Date | null {
  const value = (row.scheduled_for as string | null) ?? (row.scheduled_at as string | null);
  return value ? new Date(value) : null;
}

/** PostgREST returns a one-to-one embed as an object and a one-to-many as a list. */
function readEmbed<T>(value: unknown): T | null {
  return ((Array.isArray(value) ? value[0] : value) as T | undefined) ?? null;
}

function readFirstLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.split('\n').map((line) => line.trim()).find(Boolean) ?? null;
}

/**
 * Only what a calendar tile or list row shows, plus the campaign name and
 * caption a post is named from. body_draft carries the channels of a post that
 * has no platform of its own yet.
 */
const PLANNER_COLUMNS =
  'id, account_id, content_type, status, title, body_draft, campaign_name, prompt_context, scheduled_for, scheduled_at, placement, platform, created_at, updated_at, campaigns(name), content_variants(body)';

function mapContentItem(row: Record<string, unknown>): ContentItem {
  return {
    id: row.id as string,
    accountId: row.account_id as string,
    contentType: row.content_type as ContentItem['contentType'],
    status: row.status as ContentItem['status'],
    title: (row.title as string) ?? null,
    bodyDraft: (row.body_draft as Record<string, unknown>) ?? null,
    campaignName:
      (row.campaign_name as string | null) ?? readEmbed<{ name: string | null }>(row.campaigns)?.name ?? null,
    preview: readFirstLine(readEmbed<{ body: string | null }>(row.content_variants)?.body),
    briefTitle: readFirstLine((row.prompt_context as { brief?: { title?: unknown } } | null)?.brief?.title),
    scheduledAt: readScheduledAt(row),
    eventDate: (row.event_date as string) ?? null,
    eventEndDate: (row.event_end_date as string) ?? null,
    couponCode: (row.coupon_code as string) ?? null,
    recurringDayOfWeek: (row.recurring_day_of_week as number) ?? null,
    autoConfirm: (row.auto_confirm as boolean) ?? false,
    aiGenerationParams:
      (row.ai_generation_params as Record<string, unknown>) ?? null,
    thumbnailUrl: null,
    placement: row.placement === 'story' ? 'story' : 'feed',
    platform: isCreatablePlatform(row.platform) ? row.platform : null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

// ---------------------------------------------------------------------------
// getContentById
// ---------------------------------------------------------------------------

/**
 * Fetch a single content item by ID, scoped to the active brand.
 */
export async function getContentById(
  id: string,
  accountId: string,
): Promise<ContentItem | null> {
  if (!accountId) return null;
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from('content_items')
    .select('*')
    .eq('id', id)
    .eq('account_id', accountId)
    .is('deleted_at', null)
    .single();

  if (error || !data) {
    return null;
  }

  return mapContentItem(data as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// getContentByAccount
// ---------------------------------------------------------------------------

/**
 * Fetch content items for the active brand with optional filters.
 *
 * @param accountId        - The active brand id to scope to (required)
 * @param options.status  - Filter by one or more statuses (default: all)
 * @param options.limit   - Max rows to return (default: 50)
 * @param options.offset  - Pagination offset (default: 0)
 */
export async function getContentByAccount(
  accountId: string,
  options?: {
    status?: ContentStatus[];
    limit?: number;
    offset?: number;
  },
): Promise<ContentItem[]> {
  if (!accountId) return [];
  const supabase = await createServerSupabaseClient();
  const { status, limit = 50, offset = 0 } = options ?? {};

  let query = supabase
    .from('content_items')
    .select(PLANNER_COLUMNS)
    .eq('account_id', accountId)
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (status && status.length > 0) {
    query = query.in('status', status);
  }

  const { data, error } = await query;

  if (error || !data) {
    throw new Error(`Failed to load posts: ${error?.message ?? 'no data returned'}`);
  }

  return (data as unknown as Record<string, unknown>[]).map(mapContentItem);
}

// ---------------------------------------------------------------------------
// getContentForCalendar
// ---------------------------------------------------------------------------

/**
 * Fetch content items scheduled within a date range (for planner calendar),
 * scoped to the active brand. Matches on `scheduled_for`, or on
 * `scheduled_at` for rows without one (see readScheduledAt).
 *
 * @param accountId - The active brand id to scope to (required)
 * @param startDate - ISO date string (inclusive)
 * @param endDate   - ISO date string (inclusive)
 */
export async function getContentForCalendar(
  accountId: string,
  startDate: string,
  endDate: string,
): Promise<ContentItem[]> {
  if (!accountId) return [];
  const supabase = await createServerSupabaseClient();

  const { data, error } = await supabase
    .from('content_items')
    .select(PLANNER_COLUMNS)
    .eq('account_id', accountId)
    .is('deleted_at', null)
    // An unfinished wizard draft has no platform and is not on the calendar.
    .or('status.neq.draft,platform.not.is.null')
    .or(
      `and(scheduled_for.gte.${startDate},scheduled_for.lte.${endDate}),` +
      `and(scheduled_for.is.null,scheduled_at.gte.${startDate},scheduled_at.lte.${endDate})`,
    )
    .order('scheduled_for', { ascending: true, nullsFirst: false });

  if (error || !data) {
    throw new Error(`Failed to load the calendar: ${error?.message ?? 'no data returned'}`);
  }

  // Sorted again here so rows that only have scheduled_at fall into place.
  return (data as unknown as Record<string, unknown>[])
    .map(mapContentItem)
    .sort((a, b) => (a.scheduledAt?.getTime() ?? 0) - (b.scheduledAt?.getTime() ?? 0));
}
