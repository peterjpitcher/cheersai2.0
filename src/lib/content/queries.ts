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
import type { ContentItem } from '@/types/content';
import { isCreatablePlatform } from '@/lib/platforms/registry';

// ---------------------------------------------------------------------------
// Mapper: snake_case DB row -> camelCase ContentItem
// ---------------------------------------------------------------------------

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
  'id, account_id, content_type, status, title, body_draft, campaign_name, prompt_context, scheduled_for, placement, platform, created_at, updated_at, campaigns(name), content_variants(body)';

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
    scheduledAt: row.scheduled_for ? new Date(row.scheduled_for as string) : null,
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
// getContentForCalendar
// ---------------------------------------------------------------------------

/**
 * Fetch content items scheduled within a date range (for planner calendar),
 * scoped to the active brand, by `scheduled_for`: the time the planner saves
 * and the publisher follows.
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
    .gte('scheduled_for', startDate)
    .lte('scheduled_for', endDate)
    .order('scheduled_for', { ascending: true });

  if (error || !data) {
    throw new Error(`Failed to load the calendar: ${error?.message ?? 'no data returned'}`);
  }

  return (data as unknown as Record<string, unknown>[]).map(mapContentItem);
}
