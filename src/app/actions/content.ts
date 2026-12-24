'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { DateTime } from 'luxon';

import { actionFailure } from '@/lib/actions/result';
import { requireAuthContext } from '@/lib/auth/server';
import { assertEditable, claimForEdit, EDIT_REFUSALS, readPublishJobs } from '@/lib/content/assert-editable';
import { getPublishReadinessIssues } from '@/lib/publishing/preflight';
import { contentBriefSubmissionSchema } from '@/features/create/schemas/content-schemas';
import { resolvePreviewCandidates } from '@/lib/library/data';
import { getContentForCalendar } from '@/lib/content/queries';
import { logPublishAuditEvent } from '@/lib/publishing/audit';
import { MEDIA_BUCKET, DEFAULT_TIMEZONE } from '@/lib/constants';
import { scheduleContentBatch, validateScheduleBatch, type ScheduleSlotCopy } from '@/lib/content/schedule-batch';
import { loadManagementConfig, resolveFacebookPostLinks } from '@/lib/content/post-links';
import { readPlatformCtaLinks } from '@/lib/publishing/copy-rules';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import type { ContentItem, ContentType, Platform } from '@/types/content';
import { requireEntitledContext } from '@/lib/billing/entitlement-server';
import { ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { isCreatablePlatform } from '@/lib/platforms/registry';
import type { CreatablePlatform } from '@/lib/platforms/registry';

const logger = createLogger('content');

/**
 * What the create screens show when a save fails (tasks/SPEC-plain-error-messages.md).
 * The database's own text goes to the log; a message written for owners (plan
 * on hold, owners only) still reaches them through ownerMessage().
 */
const CONTENT_MESSAGES = {
  draftSaveFailed: 'We could not save your draft. Please try again.',
  draftLoadFailed: 'We could not load your draft. Please try again.',
  draftChanged: 'This draft was changed somewhere else, so your changes here were not saved.',
  draftInTrash: 'Your draft is in Trash, so nothing is sent twice.',
  draftBinned: 'This draft was deleted and is in Trash. Restore it there if you still want to schedule it.',
  draftBusy: 'This draft is already being scheduled. Check the planner in a moment.',
  alreadyScheduled: 'Some of these posts have already been scheduled from this draft. Reload the draft to see what is left.',
  restInTrash: 'The dates you did not schedule could not be kept in Drafts. The draft is in Trash.',
  scheduleUnknown: 'We could not tell whether your posts were scheduled. Check the planner before making them again: your draft is in Trash.',
  draftGone: 'This draft is no longer here. It may have been scheduled or deleted: check Drafts and Trash in the planner.',
  calendarLoadFailed: 'We could not load your scheduled posts. Please refresh the page to try again.',
  scheduleFailed: 'We could not schedule your posts, so nothing was scheduled. Please try again.',
  mediaCheckFailed: 'We could not check your selected images. Please try again.',
} as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Map a snake_case content_items DB row to camelCase ContentItem.
 */
function mapContentItem(row: Record<string, unknown>): ContentItem {
  return {
    id: row.id as string,
    accountId: row.account_id as string,
    contentType: row.content_type as ContentItem['contentType'],
    status: row.status as ContentItem['status'],
    title: (row.title as string) ?? null,
    bodyDraft: (row.body_draft as Record<string, unknown>) ?? null,
    campaignName: (row.campaign_name as string) ?? null,
    scheduledAt: row.scheduled_at ? new Date(row.scheduled_at as string) : null,
    eventDate: (row.event_date as string) ?? null,
    eventEndDate: (row.event_end_date as string) ?? null,
    couponCode: (row.coupon_code as string) ?? null,
    recurringDayOfWeek: (row.recurring_day_of_week as number) ?? null,
    autoConfirm: (row.auto_confirm as boolean) ?? false,
    aiGenerationParams: (row.ai_generation_params as Record<string, unknown>) ?? null,
    thumbnailUrl: null,
    placement: row.placement === 'story' ? 'story' : 'feed',
    platform: isCreatablePlatform(row.platform) ? row.platform : null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

// ---------------------------------------------------------------------------
// createDraft
// ---------------------------------------------------------------------------

/**
 * Create a new content draft from a content brief.
 * Validates input with contentBriefSubmissionSchema (which refuses an offer that has already ended), inserts into content_items.
 */
export async function createDraft(
  formData: unknown,
): Promise<{ success?: boolean; error?: string; id?: string }> {
  try {
    const { supabase, accountId } = await requireEntitledContext('create');

    const parsed = contentBriefSubmissionSchema.safeParse(formData);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
    }

    const brief = parsed.data;

    // Build the DB row from the parsed brief
    const row: Record<string, unknown> = {
      account_id: accountId,
      content_type: brief.contentType,
      status: 'draft',
      title: brief.title,
      // The shape the wizard resumes from, so a refresh before the first auto-save loses nothing.
      body_draft: { step: 0, contentType: brief.contentType, brief },
    };

    // Type-specific fields
    if (brief.contentType === 'event') {
      row.event_date = brief.eventDate;
      row.event_end_date = brief.eventEndDate ?? null;
    }
    if (brief.contentType === 'promotion') {
      row.coupon_code = brief.couponCode ?? null;
    }
    if (brief.contentType === 'weekly_recurring') {
      // Single-int column (CHECK 0-6) drives only the mid-wizard planner ghost;
      // store the first selected day. The full day set lives in body_draft.
      row.recurring_day_of_week = brief.daysOfWeek[0] ?? 1;
      row.auto_confirm = true; // weekly recurring auto-publishes once approved
    }
    if (brief.contentType === 'instant_post' && brief.publishMode === 'schedule' && brief.scheduledFor) {
      row.scheduled_at = brief.scheduledFor;
    }

    const { data, error } = await supabase
      .from('content_items')
      .insert(row)
      .select('id')
      .single();

    if (error) {
      logger.error('createDraft insert failed', toLoggableError(error), { accountId });
      return { error: CONTENT_MESSAGES.draftSaveFailed };
    }

    revalidatePath('/dashboard/create');

    return { success: true, id: (data as { id: string }).id };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('createDraft failed', toLoggableError(err));
    return { error: ownerMessage(err, CONTENT_MESSAGES.draftSaveFailed) };
  }
}

// ---------------------------------------------------------------------------
// saveDraft
// ---------------------------------------------------------------------------

/**
 * Update a draft's body_draft JSONB field (auto-save from wizard).
 * Only updates drafts owned by the current user's account, and only when the
 * stored revision is the one the caller last saw.
 */
export async function saveDraft(
  contentId: string,
  draftState: unknown,
  lastRevision: string | null = null,
): Promise<{ success?: boolean; error?: string; revision?: string; conflict?: boolean }> {
  try {
    const { supabase, accountId } = await requireEntitledContext('create');
    const revision = crypto.randomUUID();

    // Only an unfinished wizard draft: never a post, and never one that is gone.
    const update = supabase
      .from('content_items')
      .update({
        body_draft: { ...(draftState as Record<string, unknown>), revision },
        updated_at: new Date().toISOString(),
      })
      .eq('id', contentId)
      .eq('account_id', accountId)
      .eq('status', 'draft')
      .is('platform', null)
      .is('deleted_at', null);
    const { data, error } = await (lastRevision
      ? update.eq('body_draft->>revision', lastRevision)
      : update.is('body_draft->>revision', null)
    ).select('id');

    if (error) {
      logger.error('saveDraft update failed', toLoggableError(error), { accountId, contentId });
      return { error: CONTENT_MESSAGES.draftSaveFailed };
    }
    if (!data?.length) {
      const { data: current, error: lookupError } = await supabase
        .from('content_items')
        .select('id')
        .eq('id', contentId)
        .eq('account_id', accountId)
        .eq('status', 'draft')
        .is('platform', null)
        .is('deleted_at', null)
        .maybeSingle();
      if (lookupError) {
        logger.error('saveDraft lookup failed', toLoggableError(lookupError), { accountId, contentId });
        return { error: CONTENT_MESSAGES.draftSaveFailed };
      }
      return current
        ? { error: CONTENT_MESSAGES.draftChanged, conflict: true }
        : { error: CONTENT_MESSAGES.draftGone };
    }

    return { success: true, revision };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('saveDraft failed', toLoggableError(err), { contentId });
    return { error: ownerMessage(err, CONTENT_MESSAGES.draftSaveFailed) };
  }
}

// ---------------------------------------------------------------------------
// getDraft
// ---------------------------------------------------------------------------

/**
 * An unfinished wizard draft, to resume. Explicitly scoped by account_id: the
 * service-role client bypasses RLS.
 */
export async function getDraft(
  contentId: string,
): Promise<{ data?: ContentItem; error?: string }> {
  try {
    const { supabase, accountId } = await requireAuthContext();

    const { data, error } = await supabase
      .from('content_items')
      .select('*')
      .eq('id', contentId)
      .eq('account_id', accountId)
      .eq('status', 'draft')
      .is('platform', null)
      .is('deleted_at', null)
      .maybeSingle();

    if (error) {
      logger.error('getDraft lookup failed', toLoggableError(error), { accountId, contentId });
      return { error: CONTENT_MESSAGES.draftLoadFailed };
    }
    if (!data) {
      return { error: CONTENT_MESSAGES.draftGone };
    }

    return { data: mapContentItem(data as Record<string, unknown>) };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('getDraft failed', toLoggableError(err), { contentId });
    return { error: ownerMessage(err, CONTENT_MESSAGES.draftLoadFailed) };
  }
}

// ---------------------------------------------------------------------------
// getScheduledContentAction
// ---------------------------------------------------------------------------

/**
 * Server action wrapper for getContentForCalendar.
 * Required because schedule-step.tsx is a client component and cannot
 * import server-only query helpers directly.
 */
export async function getScheduledContentAction(
  startDate: string,
  endDate: string,
): Promise<{ data?: ContentItem[]; error?: string }> {
  try {
    const { accountId } = await requireAuthContext();
    const items = await getContentForCalendar(accountId, startDate, endDate);
    return { data: items };
  } catch (err) {
    unstable_rethrow(err);
    return { error: actionFailure(err, 'change a post', 'Could not do that. Please try again.').error };
  }
}

// ---------------------------------------------------------------------------
// scheduleContent
// ---------------------------------------------------------------------------

/**
 * Update a content item with a scheduled date and set status to 'scheduled'.
 * Validates that the date is in the future.
 */
export async function scheduleContent(
  contentId: string,
  scheduledAt: string,
): Promise<{ success?: boolean; error?: string }> {
  try {
    const { supabase, accountId } = await requireEntitledContext('publish');

    // Validate date is in the future. Parse via Luxon in the app timezone so a
    // naive datetime string is interpreted as Europe/London (not the server's
    // UTC), consistent with the rest of the create flow.
    const scheduledDate = DateTime.fromISO(scheduledAt, { zone: DEFAULT_TIMEZONE });
    if (!scheduledDate.isValid) {
      return { error: 'Invalid date provided' };
    }
    if (scheduledDate.toMillis() <= DateTime.now().toMillis()) {
      return { error: 'Schedule date must be in the future' };
    }

    const { data: post, error: postError } = await supabase
      .from('content_items')
      .select('status, deleted_at, platform, placement')
      .eq('id', contentId)
      .eq('account_id', accountId)
      .maybeSingle<{ status: string; deleted_at: string | null; platform: CreatablePlatform; placement: 'feed' | 'story' | null }>();
    if (postError || !post) {
      return { error: CONTENT_MESSAGES.scheduleFailed };
    }
    const refusal = assertEditable({ ...post, jobs: await readPublishJobs(supabase, contentId) });
    if (refusal) {
      return { error: refusal };
    }
    const issues = await getPublishReadinessIssues({
      supabase,
      accountId,
      contentId,
      platform: post.platform,
      placement: post.placement ?? 'feed',
    });
    if (issues.length) {
      return { error: issues.map((issue) => issue.message).join(' ') };
    }

    if (!(await claimForEdit(supabase, accountId, contentId, { scheduled_at: scheduledAt, status: 'scheduled' }))) {
      return { error: EDIT_REFUSALS.changed };
    }

    revalidatePath('/planner');
    revalidatePath('/dashboard/create');

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return { error: actionFailure(err, 'change a post', 'Could not do that. Please try again.').error };
  }
}

// ---------------------------------------------------------------------------
// approveForQueue
// ---------------------------------------------------------------------------

/**
 * Set a content item's status to 'approved' for immediate queue processing.
 * Used for "publish now" mode -- Phase 4 pipeline picks up approved items.
 */
export async function approveForQueue(
  contentId: string,
): Promise<{ success?: boolean; error?: string }> {
  try {
    const { supabase, accountId } = await requireEntitledContext('publish');

    if (!(await claimForEdit(supabase, accountId, contentId, { status: 'approved' }))) {
      return { error: EDIT_REFUSALS.changed };
    }

    revalidatePath('/planner');
    revalidatePath('/dashboard/create');

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    return { error: actionFailure(err, 'change a post', 'Could not do that. Please try again.').error };
  }
}

// ---------------------------------------------------------------------------
// Calendar items adapter for ScheduleCalendar
// ---------------------------------------------------------------------------

/** Display DTO for existing planner items on the schedule calendar */
interface CalendarItemDisplay {
  id: string;
  scheduledFor: string;
  platform: CreatablePlatform;
  status: 'draft' | 'scheduled' | 'queued' | 'publishing' | 'posted' | 'failed';
  placement?: 'feed' | 'story';
  campaignName?: string | null;
  mediaPreview?: { url: string; mediaType: 'image' | 'video' } | null;
}

/**
 * Return planner-compatible calendar items for the ScheduleCalendar component.
 * Queries content_items with scheduled_for (primary) and falls back to
 * scheduled_at for v2 draft rows that lack scheduled_for.
 * Left-joins content_variants and media_library for the first media preview.
 */
export async function getCalendarItemsAction(
  startIso: string,
  endIso: string,
): Promise<{ data?: CalendarItemDisplay[]; error?: string }> {
  try {
    const { supabase, accountId } = await requireAuthContext();

    // Query items with scheduled_for in range, scoped to current account
    const { data: rows, error } = await supabase
      .from('content_items')
      .select(`
        id,
        platform,
        status,
        placement,
        campaign_name,
        scheduled_for,
        scheduled_at,
        deleted_at,
        content_media_attachments (
          media_id,
          position,
          media_library (
            id,
            file_url,
            file_type
          )
        )
      `)
      .eq('account_id', accountId)
      .is('deleted_at', null)
      // A row is in range when EITHER timestamp column falls fully within
      // [start, end]. Expressed as an OR of two ANDs so the window can't be
      // satisfied by mixing one column's lower bound with the other's upper.
      .or(
        `and(scheduled_for.gte.${startIso},scheduled_for.lte.${endIso}),` +
        `and(scheduled_at.gte.${startIso},scheduled_at.lte.${endIso})`,
      )
      .not('status', 'eq', 'draft')
      .order('scheduled_for', { ascending: true, nullsFirst: false });

    if (error) {
      logger.error('calendar items lookup failed', toLoggableError(error), { accountId });
      return { error: CONTENT_MESSAGES.calendarLoadFailed };
    }

    const rowsList = ((rows ?? []) as Record<string, unknown>[]).filter((row) => !row.deleted_at);
    // The legacy library stores only the original. Story derivatives live on
    // media_assets, so resolve each preview using its content placement.
    const assetIds = [...new Set(rowsList.flatMap((row) => {
      const attachments = row.content_media_attachments as Array<{ media_id: string }> | null;
      return (attachments ?? []).map((attachment) => attachment.media_id);
    }))];
    type CalendarAsset = {
      id: string;
      storage_path: string;
      media_type: string;
      derived_variants: Record<string, string> | null;
    };
    const assetsById = new Map<string, CalendarAsset>();
    if (assetIds.length) {
      const { data: assets, error: assetError } = await supabase
        .from('media_assets')
        .select('id, storage_path, media_type, derived_variants')
        .eq('account_id', accountId)
        .in('id', assetIds)
        .returns<CalendarAsset[]>();
      if (assetError) {
        logger.error('calendar media lookup failed', toLoggableError(assetError), { accountId });
        return { error: CONTENT_MESSAGES.calendarLoadFailed };
      }
      for (const asset of assets ?? []) assetsById.set(asset.id, asset);
    }
    const previewRefs = new Map<string, { paths: string[]; mediaType: 'image' | 'video' }>();
    const previewPaths = new Set<string>();

    for (const row of rowsList) {
      const attachments = row.content_media_attachments as Array<Record<string, unknown>> | null;
      if (!attachments?.length) continue;

      const sorted = [...attachments].sort(
        (a, b) => ((a.position as number) ?? 0) - ((b.position as number) ?? 0),
      );
      const attachment = sorted[0];
      const asset = assetsById.get(attachment?.media_id as string);
      const firstMedia = attachment?.media_library as Record<string, unknown> | null;
      const fileUrl = asset?.storage_path ?? (typeof firstMedia?.file_url === 'string' ? firstMedia.file_url : null);
      if (!fileUrl) continue;

      const paths = resolvePreviewCandidates({
        storagePath: fileUrl,
        derivedVariants: asset?.derived_variants ?? {},
        placement: row.placement === 'story' ? 'story' : 'feed',
      }).map((candidate) => candidate.path);
      const fileType = typeof firstMedia?.file_type === 'string' ? firstMedia.file_type : '';
      previewRefs.set(row.id as string, {
        paths,
        mediaType: asset ? (asset.media_type === 'video' ? 'video' : 'image') : (fileType.startsWith('video') ? 'video' : 'image'),
      });
      for (const path of paths) previewPaths.add(path);
    }

    const signedPreviewByPath = new Map<string, string>();
    if (previewPaths.size > 0) {
      const paths = Array.from(previewPaths);
      const { data: signedPreviews, error: signError } = await supabase.storage
        .from(MEDIA_BUCKET)
        .createSignedUrls(paths, 600);

      if (signError) {
        logger.error('failed to sign calendar media previews', toLoggableError(signError.message));
      } else {
        for (const entry of signedPreviews ?? []) {
          if (entry?.path && entry.signedUrl && !entry.error) {
            signedPreviewByPath.set(entry.path, entry.signedUrl);
          }
        }
      }
    }

    const items: CalendarItemDisplay[] = [];

    for (const row of rowsList) {
      const scheduledFor = (row.scheduled_for as string) ?? (row.scheduled_at as string);
      if (!scheduledFor) continue;

      // Ensure item falls within the requested range. Compare instants (millis),
      // not raw ISO strings — mixed offsets (e.g. +01:00 vs Z) sort incorrectly
      // lexicographically and would mis-drop boundary items across BST/GMT.
      const scheduledMillis = DateTime.fromISO(scheduledFor).toMillis();
      const startMillis = DateTime.fromISO(startIso).toMillis();
      const endMillis = DateTime.fromISO(endIso).toMillis();
      if (Number.isNaN(scheduledMillis) || scheduledMillis < startMillis || scheduledMillis > endMillis) {
        continue;
      }

      let mediaPreview: CalendarItemDisplay['mediaPreview'] = null;
      const previewRef = previewRefs.get(row.id as string);
      const signedPreviewUrl = previewRef?.paths.map((path) => signedPreviewByPath.get(path)).find(Boolean);
      if (previewRef && signedPreviewUrl) {
        mediaPreview = {
          url: signedPreviewUrl,
          mediaType: previewRef.mediaType,
        };
      }
      const platform = row.platform as CalendarItemDisplay['platform'];
      const status = row.status as CalendarItemDisplay['status'];

      items.push({
        id: row.id as string,
        scheduledFor,
        platform: platform ?? 'facebook',
        status: status ?? 'draft',
        placement: (row.placement as 'feed' | 'story') ?? undefined,
        campaignName: (row.campaign_name as string) ?? null,
        mediaPreview,
      });
    }

    return { data: items };
  } catch (err) {
    unstable_rethrow(err);
    return { error: actionFailure(err, 'change a post', 'Could not do that. Please try again.').error };
  }
}

// ---------------------------------------------------------------------------
// createScheduledBatch — batch-create planner-compatible content from wizard
// ---------------------------------------------------------------------------

/** Input for createScheduledBatch — one call creates all rows for the wizard's generated previews */
interface CreateScheduledBatchInput {
  draftContentId: string;
  contentType: ContentType;
  brief: Record<string, unknown>;
  selectedMediaIds: string[];
  slotCopies: ScheduleSlotCopy[];
  platforms: Platform[];
  mode: 'schedule' | 'queue_now';
}

/**
 * Create a batch of planner-compatible content_items + content_variants from
 * the wizard's generated slot previews. Follows the createCampaignFromPlans
 * pattern in src/lib/create/service.ts.
 *
 * For event/promotion/weekly_recurring types, a campaigns row is created.
 * For instant_post, campaign creation is skipped.
 *
 * Each slotCopy x platform combination produces one content_items row with a
 * matching content_variants row and content_media_attachments entries.
 *
 * When mode is 'queue_now', publish jobs are also enqueued for each item.
 * The original wizard draft row is deleted after successful batch creation.
 */
/**
 * Each Facebook event post's own short link (tasks/SPEC-per-post-links.md). Optional: when the
 * events system cannot make them, the posts keep the event's shared link and a warning is
 * logged, so scheduling never fails over attribution.
 */
async function facebookPostLinksFor({
  accountId,
  contentType,
  brief,
  slotCopies,
  platforms,
}: {
  accountId: string;
  contentType: ContentType;
  brief: Record<string, unknown>;
  slotCopies: ScheduleSlotCopy[];
  platforms: Platform[];
}): Promise<Map<string, string> | undefined> {
  if (contentType !== 'event' || !platforms.includes('facebook')) return undefined;
  const facebookLink = readPlatformCtaLinks(brief).facebook;
  if (!facebookLink) return undefined;
  try {
    const config = await loadManagementConfig(createServiceSupabaseClient(), accountId);
    if (!config) return undefined;
    return await resolveFacebookPostLinks(config, {
      facebookLink,
      slots: slotCopies.map((slot) => ({ slotKey: slot.slotKey, scheduledAt: slot.scheduledAt })),
    });
  } catch (error) {
    logger.warn('per-post Facebook links unavailable; the posts keep the event link', {
      accountId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * The saved draft holding only the dates a batch did not schedule, or null when
 * it scheduled them all. Words for those dates stay; the scheduled ones go.
 */
function draftWithout(
  body: Record<string, unknown> | null | undefined,
  slotCopies: ScheduleSlotCopy[],
): { body: Record<string, unknown>; count: number } | null {
  type Slot = { key: string; date: string; time: string };
  const keys = new Set(slotCopies.map((slot) => slot.slotKey));
  const times = new Set(slotCopies.map((slot) =>
    DateTime.fromISO(slot.scheduledAt, { setZone: true }).setZone(DEFAULT_TIMEZONE).toFormat("yyyy-MM-dd'T'HH:mm")));
  const chosen = (body?.selectedSlots as Slot[] | undefined) ?? [];
  const slots = chosen.filter((slot) => !keys.has(slot.key) && !times.has(`${slot.date}T${slot.time}`));
  if (!body || !slots.length) return null;

  const scheduled = new Set([...keys, ...chosen.filter((slot) => !slots.includes(slot)).map((slot) => slot.key)]);
  const cards = (body.generatedSlotCopies as Array<{ slotKey: string }> | undefined) ?? [];
  const context = body.lastGenerationContext as { slots?: Array<{ key: string }> } | undefined;
  const first = slots[0]!;
  return {
    count: slots.length,
    body: {
      ...body,
      selectedSlots: slots,
      generatedSlotCopies: cards.filter((card) => !scheduled.has(card.slotKey)),
      lastGenerationContext: context
        ? { ...context, slots: (context.slots ?? []).filter((slot) => !scheduled.has(slot.key)) }
        : undefined,
      scheduledAt: DateTime.fromISO(`${first.date}T${first.time}`, { zone: DEFAULT_TIMEZONE }).toISO() ?? undefined,
      generatedCopy: undefined,
      claimedAt: undefined,
      scheduledSlotKeys: [...new Set([...((body.scheduledSlotKeys as string[] | undefined) ?? []), ...keys])],
      // A new revision, so a screen still holding the old draft cannot save over this.
      revision: crypto.randomUUID(),
    },
  };
}

export async function createScheduledBatch(
  input: CreateScheduledBatchInput,
): Promise<{
  success?: boolean;
  error?: string;
  contentItemIds?: string[];
  campaignId?: string;
  /** Some posts may have been made: the draft must not be offered again. */
  partial?: boolean;
  /** What became of posts that were not part of this batch. */
  notice?: string;
}> {
  try {
    const { supabase, accountId } = await requireEntitledContext('publish');

    const {
      draftContentId,
      contentType,
      brief,
      selectedMediaIds,
      slotCopies,
      platforms,
      mode,
    } = input;

    const invalid = validateScheduleBatch({ contentType, brief, slotCopies });
    if (invalid) {
      return { error: invalid };
    }

    // Claim the draft first, so it cannot be scheduled twice. It sits in Trash
    // while the posts are made, so a run that is cut off never leaves it in
    // Drafts ready to send again.
    const claimedAt = new Date().toISOString();
    const { data: claimed, error: claimError } = await supabase
      .from('content_items')
      .update({ deleted_at: claimedAt })
      .eq('id', draftContentId)
      .eq('account_id', accountId)
      .eq('status', 'draft')
      .is('platform', null)
      .is('deleted_at', null)
      .select('id, body_draft')
      .maybeSingle();
    if (claimError) {
      logger.error('createScheduledBatch draft claim failed', toLoggableError(claimError), { accountId });
      return { error: CONTENT_MESSAGES.scheduleFailed };
    }
    if (!claimed) {
      const { data: binned, error: lookupError } = await supabase
        .from('content_items')
        .select('deleted_at, body_draft')
        .eq('id', draftContentId)
        .eq('account_id', accountId)
        .eq('status', 'draft')
        .is('platform', null)
        .not('deleted_at', 'is', null)
        .maybeSingle();
      if (lookupError) logger.error('createScheduledBatch draft lookup failed', toLoggableError(lookupError), { accountId });
      if (!binned) return { error: 'We could not find this draft. Please start again from Create.' };
      // A claim marks the draft, a delete by hand does not. A moment old counts
      // as a claim whose mark is not written yet.
      const { deleted_at: binnedAt, body_draft: body } = binned as { deleted_at?: string; body_draft?: { claimedAt?: string } };
      const at = Date.parse(binnedAt ?? '');
      const beingScheduled = Date.parse(body?.claimedAt ?? '') === at || Date.now() - at < 10_000;
      return { error: beingScheduled ? CONTENT_MESSAGES.draftBusy : CONTENT_MESSAGES.draftBinned };
    }
    const claimedBody = (claimed as { body_draft?: Record<string, unknown> | null }).body_draft;
    const { error: markError } = await supabase
      .from('content_items')
      .update({ body_draft: { ...claimedBody, claimedAt } })
      .eq('id', draftContentId)
      .eq('account_id', accountId)
      .eq('deleted_at', claimedAt);
    if (markError) logger.error('createScheduledBatch could not mark the claimed draft', toLoggableError(markError), { accountId });

    // A screen opened before an earlier batch may still hold posts already made from this draft.
    const madeBefore = new Set((claimedBody?.scheduledSlotKeys as string[] | undefined) ?? []);
    if (slotCopies.some((slot) => madeBefore.has(slot.slotKey))) {
      const { error: undoError } = await supabase
        .from('content_items')
        .update({ deleted_at: null })
        .eq('id', draftContentId)
        .eq('account_id', accountId)
        .eq('deleted_at', claimedAt);
      if (undoError) logger.error('createScheduledBatch could not return the draft from Trash', toLoggableError(undoError), { accountId });
      return { error: CONTENT_MESSAGES.alreadyScheduled };
    }

    let scheduled: Awaited<ReturnType<typeof scheduleContentBatch>>;
    try {
      scheduled = await scheduleContentBatch(supabase, accountId, {
        contentType,
        brief,
        selectedMediaIds,
        slotCopies,
        platforms,
        mode,
        facebookPostLinks: await facebookPostLinksFor({ accountId, contentType, brief, slotCopies, platforms }),
      });
    } catch (error) {
      // What was written is unknown, so the draft stays in Trash.
      unstable_rethrow(error);
      logger.error('createScheduledBatch stopped part way', toLoggableError(error), { accountId });
      return { error: CONTENT_MESSAGES.scheduleUnknown, partial: true };
    }
    if (!scheduled.success || !scheduled.contentItemIds) {
      // Some posts were kept: offering the whole draft again would send them twice.
      if (scheduled.partial) {
        return {
          error: scheduled.error ? `${scheduled.error} ${CONTENT_MESSAGES.draftInTrash}` : CONTENT_MESSAGES.scheduleUnknown,
          partial: true,
        };
      }
      const { error: releaseError } = await supabase
        .from('content_items')
        .update({ deleted_at: null })
        .eq('id', draftContentId)
        .eq('account_id', accountId)
        .eq('deleted_at', claimedAt);
      if (releaseError) {
        logger.error('createScheduledBatch could not return the draft from Trash', toLoggableError(releaseError), { accountId });
      }
      return { error: scheduled.error ?? CONTENT_MESSAGES.scheduleFailed };
    }
    const contentItemIds = scheduled.contentItemIds;
    const campaignId = scheduled.campaignId ?? null;
    const placements = scheduled.placements ?? [];

    // Dates chosen on the draft but not part of this batch stay in Drafts;
    // otherwise the finished draft is removed.
    let notice: string | undefined;
    const rest = draftWithout(claimedBody, slotCopies);
    if (rest) {
      const { error: keepError } = await supabase
        .from('content_items')
        .update({ deleted_at: null, body_draft: rest.body, updated_at: new Date().toISOString() })
        .eq('id', draftContentId)
        .eq('account_id', accountId)
        .eq('deleted_at', claimedAt);
      if (keepError) {
        logger.error('createScheduledBatch could not keep the rest of the draft', toLoggableError(keepError), { accountId });
        notice = CONTENT_MESSAGES.restInTrash;
      } else {
        notice = rest.count === 1
          ? '1 date you have not scheduled yet is still in Drafts.'
          : `${rest.count} dates you have not scheduled yet are still in Drafts.`;
      }
    } else {
      const { error: cleanUpError } = await supabase
        .from('content_items')
        .delete()
        .eq('id', draftContentId)
        .eq('account_id', accountId)
        .eq('status', 'draft')
        .is('platform', null);
      if (cleanUpError) {
        logger.error('createScheduledBatch could not remove the finished draft', toLoggableError(cleanUpError), { accountId });
      }
    }

    // Audit the scheduling action (best-effort — never block scheduling on the
    // audit write).
    try {
      await logPublishAuditEvent({
        accountId,
        operationType: 'content_scheduled',
        resourceType: 'content_item',
        resourceId: campaignId ?? contentItemIds[0] ?? draftContentId,
        details: {
          mode,
          contentType,
          placements,
          itemCount: contentItemIds.length,
          campaignId: campaignId ?? null,
        },
      });
    } catch (auditErr) {
      logger.error('audit log failed (non-fatal)', toLoggableError(auditErr instanceof Error ? auditErr.message : auditErr));
    }

    revalidatePath('/planner');
    revalidatePath('/dashboard/create');

    return {
      success: true,
      contentItemIds,
      campaignId: campaignId ?? undefined,
      ...(notice ? { notice } : {}),
    };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('createScheduledBatch failed', toLoggableError(err));
    return { error: ownerMessage(err, CONTENT_MESSAGES.scheduleFailed) };
  }
}


