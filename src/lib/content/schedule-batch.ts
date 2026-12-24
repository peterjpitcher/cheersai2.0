import type { SupabaseClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';

import { contentBriefSubmissionSchema } from '@/features/create/schemas/content-schemas';
import { normaliseBannerText, validateBannerText } from '@/lib/banner/text';
import { DEFAULT_TIMEZONE, WEEKLY_MAX_OCCURRENCES } from '@/lib/constants';
import { buildGenerationTemporalContext } from '@/lib/create/temporal-context';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { beforePromotionWindow, promotionWindowMessage } from '@/lib/management-app/promotion-window';
import { buildCampaignMetadata, mapCampaignType } from '@/lib/publishing/build-campaign-metadata';
import { withPostLink } from '@/lib/content/post-links';
import { ensureLibraryCopies } from '@/lib/library/library-copies';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { buildPreviewData, composePublishBody, needsCopy } from '@/lib/publishing/compose-body';
import { checkSendConnection, getMetaConnectionIssues } from '@/lib/publishing/preflight';
import { readPlatformCtaLinks } from '@/lib/publishing/copy-rules';
import { discardUnsentJobs } from '@/lib/publishing/discard-unsent';
import { enqueueAndDispatch } from '@/lib/publishing/queue';
import type { ContentType, Platform, PlatformCopy } from '@/types/content';
import { preparePins, type PinCopy } from '@/lib/content/schedule-pins';
import { isBlockedPlatform, isCreatablePlatform, type CreatablePlatform } from '@/lib/platforms/registry';
import { isSendPlatform } from '@/lib/platform-send/model';
import { PIN_MESSAGES } from '@/lib/publishing/pin';
import { sendMediaProblem } from '@/lib/publishing/send-media';
import { hasTimePassed, metaFeedPostIssues, POST_MESSAGES } from '@/lib/publishing/post-rules';
import { isMetaPlatform, PLATFORM_LABELS } from '@/lib/platforms/registry';
import { formatUkShortDateTime } from '@/lib/utils/date';

/**
 * Scheduling a batch of posts: the one path that writes planner content for
 * the create wizard (createScheduledBatch) and for ops tools such as the
 * calendar fill (tasks/SPEC-social-calendar-fill.md), so both make exactly the
 * same rows. Callers own authentication; this takes a service-role client and
 * the account the posts belong to.
 */

const logger = createLogger('schedule-batch');

export const SCHEDULE_MESSAGES = {
  scheduleFailed: 'We could not schedule your posts, so nothing was scheduled. Please try again.',
  mediaCheckFailed: 'We could not check your selected images. Please try again.',
  partlySending: 'We could not schedule everything. Some posts had already started sending, so they were kept.',
  checkPlanner: 'The rest were not scheduled. Check the planner before making them again.',
  unknownOutcome: 'We could not schedule everything and could not clear up. Check the planner before making these posts again.',
} as const;

export interface ScheduleSlotCopy {
  slotKey: string;
  scheduledAt: string;
  label?: string;
  copy: PlatformCopy;
  /** Media for this slot; falls back to selectedMediaIds when absent */
  mediaIds?: string[];
  /** Optional free-text overlay label; blank/undefined = no overlay */
  bannerTextOverride?: string;
}

export interface ScheduleBatchInput {
  contentType: ContentType;
  brief: Record<string, unknown>;
  selectedMediaIds: string[];
  slotCopies: ScheduleSlotCopy[];
  platforms: Platform[];
  mode: 'schedule' | 'queue_now';
  /** Add the posts to this campaign (it must be the account's) instead of creating one. */
  existingCampaignId?: string;
  /**
   * Each slot's own Facebook link, by slot key (tasks/SPEC-per-post-links.md). A Facebook feed
   * post of a slot listed here carries it instead of the event's shared link.
   */
  facebookPostLinks?: ReadonlyMap<string, string>;
}

export interface ScheduleBatchResult {
  success?: boolean;
  error?: string;
  contentItemIds?: string[];
  campaignId?: string;
  placements?: Array<'feed' | 'story'>;
  /** Posts were left behind, or may have been: do not offer the same batch again. */
  partial?: boolean;
}

function isPlacement(value: unknown): value is 'feed' | 'story' {
  return value === 'feed' || value === 'story';
}

function resolveBatchPlacements(
  contentType: ContentType,
  brief: Record<string, unknown>,
): Array<'feed' | 'story'> {
  if (contentType === 'story') return ['story'];

  if (contentType === 'event' || contentType === 'promotion') {
    const placements = Array.isArray(brief.placements)
      ? brief.placements.filter(isPlacement)
      : [];
    if (placements.length) return Array.from(new Set(placements));

    // This reads the raw brief, not the Zod-parsed one, so the schema default
    // never reaches here. The fallback has to be stated again, and it differs by
    // type: an event posts to the feed and as a story on every posting day, so a
    // brief that arrives without placements (an older draft, say) must still get
    // both. Promotions stay feed-only unless asked otherwise.
    return contentType === 'event' ? ['feed', 'story'] : ['feed'];
  }

  // An ops tool may ask for a weekly or one-off post on the feed and as a story
  // together (tasks/SPEC-social-calendar-fill.md). The wizard never sends
  // placements for these types (a content-type change resets the form), so its
  // posts are unchanged: one placement, the weekly brief's own choice.
  const requested = Array.isArray(brief.placements) ? Array.from(new Set(brief.placements.filter(isPlacement))) : [];
  if (contentType === 'weekly_recurring') {
    if (requested.length) return requested;
    return brief.placement === 'story' ? ['story'] : ['feed'];
  }

  return requested.length ? requested : ['feed'];
}

/**
 * The requested platforms that can be scheduled. The list comes from the client,
 * and the database accepts LinkedIn and Pinterest, so anything this brand may
 * not use is dropped here, before any write. Those two need the brand's switch,
 * read from the database; a failed read counts as off.
 */
async function schedulablePlatforms(
  supabase: SupabaseClient,
  accountId: string,
  platforms: Platform[],
): Promise<CreatablePlatform[]> {
  let switches = { linkedin: false, pinterest: false };
  if (platforms.some(isSendPlatform)) {
    const { data, error } = await supabase
      .from('accounts')
      .select('linkedin_enabled, pinterest_enabled')
      .eq('id', accountId)
      .maybeSingle<{ linkedin_enabled: boolean | null; pinterest_enabled: boolean | null }>();
    if (!error) {
      switches = { linkedin: data?.linkedin_enabled === true, pinterest: data?.pinterest_enabled === true };
    }
  }
  return platforms.filter(isCreatablePlatform).filter((platform) => !isBlockedPlatform(platform, switches));
}

/** LinkedIn and Pinterest have no stories. */
function takesPlacement(platform: CreatablePlatform, placement: 'feed' | 'story'): boolean {
  return placement === 'feed' || !isSendPlatform(platform);
}

// ---------------------------------------------------------------------------
// Rollback helper
// ---------------------------------------------------------------------------

interface RollbackOptions {
  supabase: ReturnType<typeof Object>;
  contentItemIds: string[];
  /** The status each post is released with. */
  releaseStatus: (contentItemId: string) => 'scheduled' | 'queued';
  accountId: string;
  campaignId: string | null;
  deleteCampaign: boolean;
}

/** Ids in one request: a longer list makes an address the server refuses. */
const ID_CHUNK = 100;

function chunks<T>(items: T[]): T[][] {
  return Array.from({ length: Math.ceil(items.length / ID_CHUNK) }, (_, i) => items.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK));
}

/** A job of the app's own, or a Google post, that has gone out or may have. */
function hasStarted(job: { state: string; claimed_at: string | null }): boolean {
  if (job.state === 'held') return Boolean(job.claimed_at);
  return ['sending', 'claimed', 'sent', 'uncertain'].includes(job.state);
}

/**
 * Undo a batch that was not saved whole. Its posts go back to draft, which
 * nothing sends, then every one that no sender has taken is deleted. A post
 * being sent, sent, or unconfirmed is kept and put back as it was.
 */
async function rollbackCreatedScheduledBatch({
  supabase,
  contentItemIds,
  releaseStatus,
  accountId,
  campaignId,
  deleteCampaign,
}: RollbackOptions): Promise<{ kept: string[]; failed: boolean }> {
  const db = supabase as SupabaseClient;
  const kept = new Set<string>();
  // A failed write comes back as { error } and does not throw, so each is checked.
  const done = <T extends { error: unknown }>(result: T): T => {
    if (result.error) throw result.error;
    return result;
  };

  try {
    // 1. Take back anything already released, before looking at who has it.
    for (const ids of chunks(contentItemIds)) {
      done(await db.from('content_items').update({ status: 'draft' }).eq('account_id', accountId).in('id', ids).in('status', ['scheduled', 'queued']));
    }

    for (const ids of chunks(contentItemIds)) {
      // 2. Posts a sender has moved on, or has taken in its own table.
      const { data: posts } = done(await db.from('content_items').select('id, status').eq('account_id', accountId).in('id', ids));
      for (const post of (posts ?? []) as Array<{ id: string; status: string }>) {
        if (post.status && !['draft', 'failed'].includes(post.status)) kept.add(post.id);
      }
      for (const table of ['platform_send_jobs', 'gbp_posts']) {
        const { data: jobs } = done(await db.from(table).select('content_item_id, state, claimed_at').eq('account_id', accountId).in('content_item_id', ids));
        for (const job of (jobs ?? []) as Array<{ content_item_id: string; state: string; claimed_at: string | null }>) {
          if (hasStarted(job)) kept.add(job.content_item_id);
        }
      }

      // 3. Delete the publish jobs nothing has taken, then what belongs to the rest.
      const open = ids.filter((id) => !kept.has(id));
      if (!open.length) continue;
      const unsent = await discardUnsentJobs(db, accountId, open);
      unsent.kept.forEach((id) => kept.add(id));
      if (!unsent.discard.length) continue;
      done(await db.from('content_media_attachments').delete().in('content_item_id', unsent.discard));
      done(await db.from('content_variants').delete().in('content_item_id', unsent.discard));
      done(await db.from('content_items').delete().eq('account_id', accountId).in('id', unsent.discard));
    }

    // 4. A kept post goes on as it was going to.
    for (const id of kept) {
      done(await db.from('content_items').update({ status: releaseStatus(id) }).eq('account_id', accountId).eq('id', id).eq('status', 'draft'));
    }
    // 5. Delete the campaign, unless a kept post still belongs to it
    if (deleteCampaign && campaignId && !kept.size) {
      done(await db.from('campaigns').delete().eq('account_id', accountId).eq('id', campaignId));
    }
  } catch (rollbackErr) {
    // Rollback failed: log IDs for manual cleanup
    console.error(
      '[createScheduledBatch] ROLLBACK FAILED. Manual cleanup needed.',
      { contentItemIds, campaignId, error: rollbackErr },
    );
    return { kept: [...kept], failed: true };
  }
  return { kept: [...kept], failed: false };
}

/** "That time has passed", naming the posts it applies to. */
function timePassedMessage(times: string[]): string {
  const named = times
    .map((iso) => DateTime.fromISO(iso, { setZone: true }).setZone(DEFAULT_TIMEZONE))
    .filter((at) => at.isValid)
    .map((at) => at.toFormat('ccc d LLL, HH:mm'));
  return named.length ? `${POST_MESSAGES.timePassed} (${named.join('; ')})` : POST_MESSAGES.timePassed;
}

/**
 * Everything checked before a batch writes anything: the brief, the event-order
 * rule, the slot cap and overlay text. Returns the reason to refuse, or null.
 */
export function validateScheduleBatch({
  contentType,
  brief,
  slotCopies,
}: Pick<ScheduleBatchInput, 'contentType' | 'brief' | 'slotCopies'>): string | null {
  // Re-validate the brief server-side — this batch path is a trust boundary
  // and must not rely on the client having validated. The discriminated union
  // keys off contentType (passed as a sibling field), so inject it. We keep
  // the original brief object (downstream reads several fields by key) and
  // only reject when it is not a well-formed content brief, or is an offer
  // whose dates cannot work (ended, or starting after it ends).
  const briefValidation = contentBriefSubmissionSchema.safeParse({ ...brief, contentType });
  if (!briefValidation.success) {
    return briefValidation.error.issues[0]?.message ?? 'Invalid content brief';
  }

  // Authoritative occurrence cap (the wizard also enforces this client-side).
  // Each slot is one upfront AI generation the user reviewed. Weekly recurring
  // allows a longer run (WEEKLY_MAX_OCCURRENCES); other types keep the standard
  // 12-slot cap that matches the schedule step's MAX_SLOTS_DEFAULT.
  const maxBatchSlots = contentType === 'weekly_recurring' ? WEEKLY_MAX_OCCURRENCES : 12;
  if (slotCopies.length > maxBatchSlots) {
    return `You can schedule at most ${maxBatchSlots} posts at once. Remove a date or shorten the range.`;
  }
  if (contentType === 'weekly_recurring' && slotCopies.length < 1) {
    return 'Select at least one date to publish.';
  }

  // The event-order rule (tasks/SPEC-social-calendar-fill.md): no post before
  // the event before this one has finished. Checked before any write.
  const parsedBrief = briefValidation.data;
  if (parsedBrief.contentType === 'event' && parsedBrief.promotionWindow) {
    const window = parsedBrief.promotionWindow;
    const nowLondon = DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate() ?? '';
    const early = slotCopies.some((slot) => {
      const day = slot.scheduledAt
        ? DateTime.fromISO(slot.scheduledAt, { setZone: true }).setZone(DEFAULT_TIMEZONE).toISODate() ?? ''
        : nowLondon;
      return beforePromotionWindow(day, window);
    });
    if (early) return promotionWindowMessage(parsedBrief.eventName, window);
  }

  // Validate per-post overlay text before any writes (all-or-nothing, like the
  // brief gate above). Blank is valid (= no overlay); non-blank must match the
  // shared banner-text charset so we never persist text the renderer would 400 on.
  for (const slot of slotCopies) {
    const overlayCheck = validateBannerText(slot.bannerTextOverride);
    if (!overlayCheck.ok) {
      return overlayCheck.reason;
    }
  }

  return null;
}

/**
 * Write a batch: one content item per slot, placement and platform, each with
 * its variant (publish text, stored copy, media, overlay) and publish job; a
 * campaign for events, promotions and weekly posts unless one is given. All or
 * nothing: a failed write rolls back what was created.
 */
export async function scheduleContentBatch(
  supabase: SupabaseClient,
  accountId: string,
  input: ScheduleBatchInput,
): Promise<ScheduleBatchResult> {
  const { contentType, brief, selectedMediaIds, platforms, mode, existingCampaignId } = input;
  // "Post now" means now. A slot may carry the time the words were written,
  // which after a day would count as too late to send, so a gone time is replaced.
  const postingAt = new Date().toISOString();
  const slotCopies = mode === 'queue_now'
    ? input.slotCopies.map((slot) => (Date.parse(slot.scheduledAt) > Date.parse(postingAt) ? slot : { ...slot, scheduledAt: postingAt }))
    : input.slotCopies;
  const invalid = validateScheduleBatch({ contentType, brief, slotCopies });
  if (invalid) return { error: invalid };

  // A time that has gone would be sent at once. Posting now is its own mode.
  if (mode === 'schedule') {
    const passed = slotCopies.filter((slot) => hasTimePassed(slot.scheduledAt));
    if (passed.length) return { error: timePassedMessage(passed.map((slot) => slot.scheduledAt)) };
  }

  const placements = resolveBatchPlacements(contentType, brief);

  const eligiblePlatforms = await schedulablePlatforms(supabase, accountId, platforms);
  // The rows that would really be written. Checked before any write.
  const makes = (placement: 'feed' | 'story'): boolean =>
    placements.includes(placement) && eligiblePlatforms.some((platform) => takesPlacement(platform, placement));
  if (!makes('feed') && !makes('story')) {
    return { error: 'Select Facebook or Instagram when scheduling stories.' };
  }
  const sendPlatforms = makes('feed') ? eligiblePlatforms.filter(isSendPlatform) : [];
  // LinkedIn and Pinterest never go out without words.
  if (sendPlatforms.includes('linkedin') && slotCopies.some((slot) => needsCopy('linkedin', slot.copy.linkedin))) {
    return { error: 'A LinkedIn post has no words. Write or generate the LinkedIn copy, then try again.' };
  }
  if (sendPlatforms.includes('pinterest') && slotCopies.some((slot) => needsCopy('pinterest', slot.copy.pinterest))) {
    return { error: PIN_MESSAGES.noDescription };
  }
  // Nor without a working connection, checked as approval and the planner check
  // it: otherwise the first the owner hears of it is a failed post.
  const connectionProblems: string[] = [];
  for (const platform of eligiblePlatforms) {
    try {
      if (isMetaPlatform(platform)) {
        const issues = await getMetaConnectionIssues({ supabase, accountId, platform });
        connectionProblems.push(...issues.map((issue) => issue.message));
      } else if (sendPlatforms.includes(platform)) {
        const { issue } = await checkSendConnection({ supabase, accountId, platform });
        if (issue) connectionProblems.push(issue.message);
      }
    } catch (error) {
      logger.error('scheduleContentBatch connection check failed', toLoggableError(error), { accountId, platform });
      return { error: SCHEDULE_MESSAGES.scheduleFailed };
    }
  }
  if (connectionProblems.length) return { error: connectionProblems.join(' ') };

  // Trust boundary: media ids arrive from the client and are written straight
  // into content_variants.media_ids, which the service-role publish worker
  // later resolves. Verify ownership here, before any write, so another
  // account's asset is refused now rather than missing when the post is sent.
  const submittedMediaIds = Array.from(
    new Set(slotCopies.flatMap((slot) => slot.mediaIds ?? selectedMediaIds)),
  );

  const mediaTypes = new Map<string, string | null>();
  if (submittedMediaIds.length > 0) {
    const { data: ownedMedia, error: ownedMediaError } = await supabase
      .from('media_assets')
      .select('id, media_type')
      .eq('account_id', accountId)
      .in('id', submittedMediaIds)
      .returns<Array<{ id: string; media_type: string | null }>>();

    if (ownedMediaError) {
      logger.error('createScheduledBatch media ownership check failed', toLoggableError(ownedMediaError), { accountId });
      return { error: SCHEDULE_MESSAGES.mediaCheckFailed };
    }

    const ownedIds = new Set((ownedMedia ?? []).map((row) => row.id));
    if (submittedMediaIds.some((id) => !ownedIds.has(id))) {
      // Deliberately vague: this must not confirm to a caller whether a given
      // UUID exists on another account.
      return { error: 'One or more selected images are not available. Reselect your media.' };
    }
    for (const row of ownedMedia ?? []) mediaTypes.set(row.id, row.media_type);
  }

  // LinkedIn's and Pinterest's own media rules, so the owner is told now rather
  // than when the post is sent.
  for (const platform of sendPlatforms) {
    for (const slot of slotCopies) {
      const types = (slot.mediaIds ?? selectedMediaIds).map((id) => mediaTypes.get(id));
      const problem = sendMediaProblem(platform, types);
      if (problem) return { error: problem };
    }
  }

  const ctaLinks = readPlatformCtaLinks(brief);
  const ctaLabel = typeof brief.ctaLabel === 'string' ? brief.ctaLabel : undefined;
  // The words each post will carry, built once so the check and the write agree.
  const feedBody = (platform: CreatablePlatform, slot: ScheduleSlotCopy, copy: PlatformCopy[CreatablePlatform]): string => {
    // A Facebook post's own link, when the management app made one for its slot.
    const postLink = platform === 'facebook' ? input.facebookPostLinks?.get(slot.slotKey) : undefined;
    // A caption the owner edited is published as written, so the post's link goes into it too.
    const slotCopy = postLink && copy && typeof copy.publishBodyOverride === 'string'
      ? { ...copy, publishBodyOverride: withPostLink(copy.publishBodyOverride, ctaLinks.facebook, postLink) }
      : copy;
    return slotCopy ? composePublishBody(platform, slotCopy, { ctaLinks: slotLinks(platform, slot), contentType, ctaLabel }) : '';
  };
  const slotLinks = (platform: CreatablePlatform, slot: ScheduleSlotCopy) => {
    const postLink = platform === 'facebook' ? input.facebookPostLinks?.get(slot.slotKey) : undefined;
    return postLink ? { ...ctaLinks, facebook: postLink } : ctaLinks;
  };

  // Facebook's and Instagram's own rules for feed posts, so nothing is
  // scheduled that the sender would refuse or send only part of.
  if (makes('feed')) {
    for (const platform of eligiblePlatforms.filter(isMetaPlatform)) {
      for (const slot of slotCopies) {
        const types = (slot.mediaIds ?? selectedMediaIds).map((id) => mediaTypes.get(id));
        const copy = slot.copy[platform];
        // A link or hashtags alone are not a caption.
        const words = (copy?.publishBodyOverride ?? copy?.body ?? '').trim();
        const [issue] = metaFeedPostIssues(platform, types, words ? feedBody(platform, slot, copy) : '');
        if (issue) return { error: issue.message };
      }
    }
  }

  let pins: PinCopy[] = [];
  if (sendPlatforms.includes('pinterest')) {
    const prepared = await preparePins(supabase, accountId, {
      slotCopies,
      postLink: readPlatformCtaLinks(brief).facebook ?? undefined,
      contentType,
    });
    if (!prepared.ok) return { error: prepared.error };
    pins = prepared.pins;
  }

  // Stories have a hard media contract the publish worker enforces: exactly one
  // asset, an image, with a ready 1080x1920 derivative. Checking only for "at
  // least one" lets a user schedule a story that is guaranteed to fail at
  // publish time, long after the UI told them it was ready. Applies to any story
  // placement (story content type, or event/promotion/weekly with a story
  // placement).
  //
  // The messages are copied verbatim from getPublishReadinessIssues in
  // src/lib/publishing/preflight.ts so the wording matches the planner's
  // preflight errors. Preflight itself cannot be reused here: it keys every
  // check off a content_items id, and on this path the content rows do not
  // exist yet.
  //
  // Scope matters on a mixed batch. When the brief asks for a feed post AND a
  // story, the story row carries only the first asset (see variantMedia below),
  // so the strict "exactly one" count would reject a perfectly valid two-image
  // feed post and write nothing at all. Story-only batches keep the count check:
  // there the extra images have nowhere to go, so the user must be told rather
  // than silently truncated.
  if (makes('story')) {
    const storyOnlyBatch = !placements.includes('feed');
    const storySlotMedia = slotCopies.map((slot) => slot.mediaIds ?? selectedMediaIds);

    if (storySlotMedia.some((mediaIds) => mediaIds.length === 0)) {
      return { error: 'Stories require one processed image. Add a story image before scheduling.' };
    }
    if (storyOnlyBatch && storySlotMedia.some((mediaIds) => mediaIds.length !== 1)) {
      return { error: 'Stories can only include one image.' };
    }

    // Validate exactly what the story row will publish: the first asset of each
    // slot. On a story-only batch that is the slot's single asset anyway.
    const storyMediaIds = Array.from(new Set(storySlotMedia.map((mediaIds) => mediaIds[0])));
    const { data: storyAssets, error: storyAssetsError } = await supabase
      .from('media_assets')
      .select('id, media_type, derived_variants')
      .eq('account_id', accountId)
      .in('id', storyMediaIds)
      .returns<Array<{
        id: string;
        media_type: string | null;
        derived_variants: Record<string, unknown> | null;
      }>>();

    if (storyAssetsError) {
      logger.error('createScheduledBatch story media check failed', toLoggableError(storyAssetsError), { accountId });
      return { error: SCHEDULE_MESSAGES.mediaCheckFailed };
    }

    const storyAssetsById = new Map((storyAssets ?? []).map((row) => [row.id, row]));
    for (const mediaId of storyMediaIds) {
      const asset = storyAssetsById.get(mediaId);
      if (!asset) {
        return { error: 'One or more media assets are missing. Reattach media before scheduling.' };
      }
      if (asset.media_type !== 'image') {
        return { error: 'Stories only support images.' };
      }
      const storyVariant = asset.derived_variants?.story;
      if (typeof storyVariant !== 'string' || storyVariant.length === 0) {
        return { error: 'Story image is still processing. Wait for derivatives or choose another image.' };
      }
    }
  }

  // The automatic date strip on event posts follows the brand's banner switch.
  let bannersOn = true;
  if (contentType === 'event') {
    const { data: defaults, error: defaultsError } = await supabase
      .from('posting_defaults')
      .select('banners_enabled')
      .eq('account_id', accountId)
      .maybeSingle<{ banners_enabled: boolean | null }>();
    if (defaultsError) {
      logger.error('createScheduledBatch banner setting read failed', toLoggableError(defaultsError), { accountId });
      return { error: SCHEDULE_MESSAGES.scheduleFailed };
    }
    bannersOn = defaults?.banners_enabled ?? true;
  }

  // Create a campaign row for types that need one
  let campaignId: string | null = null;
  // Only a campaign made here is deleted by a rollback; an existing one stays.
  let createdCampaign = false;
  const needsCampaign =
    contentType === 'event' ||
    contentType === 'promotion' ||
    contentType === 'weekly_recurring';

  if (needsCampaign && existingCampaignId) {
    // A tool adding posts to a campaign that already exists: it must be this account's.
    const { data: existingCampaign, error: existingCampaignError } = await supabase
      .from('campaigns')
      .select('id, campaign_type')
      .eq('id', existingCampaignId)
      .eq('account_id', accountId)
      .maybeSingle<{ id: string; campaign_type: string | null }>();
    if (existingCampaignError) {
      logger.error('scheduleContentBatch campaign lookup failed', toLoggableError(existingCampaignError), { accountId });
      return { error: SCHEDULE_MESSAGES.scheduleFailed };
    }
    if (!existingCampaign) return { error: 'That campaign no longer exists.' };
    // The planner reads a post's timing and date labels from its campaign's
    // type, so event posts may only join an event campaign, and so on.
    if (existingCampaign.campaign_type !== mapCampaignType(contentType)) {
      return { error: 'These posts are a different kind from that campaign, so they were not added to it.' };
    }
    campaignId = existingCampaignId;
  } else if (needsCampaign) {
    const campaignName =
      (brief.title as string) ??
      (brief.eventTitle as string) ??
      `${contentType} campaign`;

    // Build timing-compatible metadata for extractCampaignTiming() and
    // map weekly_recurring -> 'weekly' for campaign_type compatibility
    const metadata = buildCampaignMetadata(contentType, brief, slotCopies.length);
    // Bound the link-in-bio card to the actual posts: derive the weekly end date
    // from the last real occurrence rather than trusting the client's brief.endDate.
    if (contentType === 'weekly_recurring' && slotCopies.length > 0) {
      const lastSlotIso = slotCopies
        .map((s) => s.scheduledAt)
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .sort()
        .at(-1);
      if (lastSlotIso) {
        metadata.endDate = lastSlotIso.slice(0, 10); // YYYY-MM-DD of the final occurrence
      }
    }
    const campaignType = mapCampaignType(contentType);

    // Weekly campaigns surface their CTA on the link-in-bio page for the run.
    // readPlatformCtaLinks only returns http(s) URLs. First entry in the card's
    // link resolution chain (campaigns.link_in_bio_url -> metadata.*). The card
    // is tapped from the Instagram bio, so it carries the Instagram link when
    // the brief has its own, and those clicks are counted as Instagram ones.
    const briefLinks = readPlatformCtaLinks(brief);
    const linkInBioUrl =
      contentType === 'weekly_recurring' && brief.placement !== 'story'
        ? (briefLinks.instagram ?? briefLinks.facebook ?? null)
        : null;

    const { data: campaignRow, error: campaignError } = await supabase
      .from('campaigns')
      .insert({
        account_id: accountId,
        name: campaignName,
        campaign_type: campaignType,
        status: 'scheduled',
        metadata,
        link_in_bio_url: linkInBioUrl,
      })
      .select('id')
      .single();

    if (campaignError) {
      logger.error('createScheduledBatch campaign insert failed', toLoggableError(campaignError), { accountId });
      return { error: SCHEDULE_MESSAGES.scheduleFailed };
    }

    campaignId = campaignRow.id as string;
    createdCampaign = true;
  }

  // Build content_items rows: one per slotCopy x platform
  const contentRows: Record<string, unknown>[] = [];
  const slotPlatformIndex: Array<{ slotIdx: number; platform: CreatablePlatform; placement: 'feed' | 'story' }> = [];

  for (let si = 0; si < slotCopies.length; si++) {
    const slot = slotCopies[si];
    const temporalContext = buildGenerationTemporalContext({
      contentType,
      brief,
      scheduledAt: slot.scheduledAt,
    });
    for (const placement of placements) {
      for (const platform of eligiblePlatforms) {
        if (!takesPlacement(platform, placement)) continue;
        // The app sends LinkedIn and Pinterest itself from a scheduled post with a time, also
        // for "publish now": it never waits in a queued state.
        const appSent = isSendPlatform(platform);
        contentRows.push({
          account_id: accountId,
          campaign_id: campaignId,
          platform,
          placement,
          scheduled_for: appSent ? (slot.scheduledAt ?? new Date().toISOString()) : slot.scheduledAt,
          scheduled_at: slot.scheduledAt, // bridge column for v2 compat
          content_type: contentType,
          // Nothing sends a draft. The batch is released in one write at the end.
          status: 'draft',
          prompt_context: {
            slotKey: slot.slotKey,
            slotLabel: slot.label ?? null,
            placement,
            ...temporalContext,
            brief,
          },
          auto_generated: true,
        });
        slotPlatformIndex.push({ slotIdx: si, platform, placement });
      }
    }
  }

  if (!contentRows.length) {
    return { error: 'No content to schedule — select at least one platform.' };
  }

  const { data: insertedContent, error: contentError } = await supabase
    .from('content_items')
    .insert(contentRows)
    .select('id, platform');

  if (contentError) {
    logger.error('createScheduledBatch content_items insert failed', toLoggableError(contentError), { accountId });
    if (createdCampaign && campaignId) {
      const { error: campaignDeleteError } = await supabase
        .from('campaigns')
        .delete()
        .eq('account_id', accountId)
        .eq('id', campaignId);
      if (campaignDeleteError) {
        logger.error('createScheduledBatch could not remove the empty campaign', toLoggableError(campaignDeleteError), { accountId, campaignId });
      }
    }
    return { error: SCHEDULE_MESSAGES.scheduleFailed };
  }

  const insertedItems = (insertedContent ?? []) as Array<{
    id: string;
    platform: string;
  }>;

  // Build content_variants rows — one per inserted content_item.
  // Uses composePublishBody to assemble the full publishable text
  // (body + hashtags + CTA/link-in-bio) and buildPreviewData to store
  // the structured copy for audit/edit fidelity.
  // Resolve the media for a slot. An explicit array (including an empty one,
  // i.e. media deliberately cleared) is respected; only fall back to the
  // wizard-level selection when a slot carries no media field at all.
  const resolveSlotMedia = (slot: (typeof slotCopies)[number]): string[] =>
    slot.mediaIds ?? selectedMediaIds;
  // Media is chosen per slot but written per placement. Stories publish exactly
  // one asset (the worker throws on anything else), so a story row takes only
  // the first asset while the feed row keeps the whole selection. This is the
  // same first-asset rule the wizard's mixed-placement story preview shows.
  const resolvePlacementMedia = (
    slotMedia: string[],
    placement: 'feed' | 'story',
  ): string[] => (placement === 'story' ? slotMedia.slice(0, 1) : slotMedia);
  const variantPayloads = insertedItems.map((item, index) => {
    const { slotIdx, platform, placement } = slotPlatformIndex[index];
    const slot = slotCopies[slotIdx];
    const copy = platform === 'pinterest' ? pins[slotIdx] : slot.copy[platform];
    const slotCtaLinks = slotLinks(platform, slot);
    const postLink = platform === 'facebook' ? input.facebookPostLinks?.get(slot.slotKey) : undefined;
    // The stored copy carries the post's own link too, as the body does.
    const slotCopy = postLink && copy && typeof copy.publishBodyOverride === 'string'
      ? { ...copy, publishBodyOverride: withPostLink(copy.publishBodyOverride, ctaLinks.facebook, postLink) }
      : copy;
    const body = placement === 'story' ? '' : feedBody(platform, slot, copy);
    const previewData = placement === 'story'
      ? null
      : slotCopy
      ? buildPreviewData(platform, slotCopy, {
          slotLabel: slot.label,
          slotKey: slot.slotKey,
          brief,
        }, { ctaLinks: slotCtaLinks, contentType })
      : null;
    const variantMedia = resolvePlacementMedia(resolveSlotMedia(slot), placement);

    // Overlays are opt-in per post. Derive the overlay once per slot; it applies
    // to every platform variant of that slot. Write an explicit banner_enabled
    // (never NULL) so the resolver's account-default fallback can't re-enable it,
    // and keep the invariant "enabled implies non-empty text or a computed label".
    // Placement is deliberately not consulted: stories follow the same rule as
    // feed posts (see tasks/SPEC-story-text-overlays.md section 4.1).
    const overlay = normaliseBannerText(slot.bannerTextOverride);
    // Events auto-enable a dynamic date overlay even without typed text: the
    // banner is enabled with a null override so the worker prints the per-post
    // proximity label (TONIGHT, THIS FRIDAY, FRIDAY 17TH JULY). Other content
    // types stay opt-in, enabled only when text is typed.
    //
    // This applies to artwork imported from the management app too. That
    // artwork was previously exempt on the grounds that it already carries
    // its own date, but the strip prints a proximity label, not a date, and
    // no static artwork can say TONIGHT or THIS FRIDAY.
    const autoOverlayForEvent = contentType === 'event' && bannersOn;
    // LinkedIn and Pinterest are sent the image as it is: nothing draws a banner on it.
    const banner = !isSendPlatform(platform) && (overlay !== null || autoOverlayForEvent);

    return {
      content_item_id: item.id,
      body,
      preview_data: previewData,
      media_ids: variantMedia.length > 0 ? variantMedia : null,
      banner_enabled: banner,
      banner_text_override: isSendPlatform(platform) ? null : overlay,
    };
  });

  const { error: variantError } = await supabase
    .from('content_variants')
    .upsert(variantPayloads, { onConflict: 'content_item_id' });

  const releaseStatus = (position: number): 'scheduled' | 'queued' =>
    mode === 'schedule' || isSendPlatform(slotPlatformIndex[position]!.platform) ? 'scheduled' : 'queued';

  /** Undo everything this batch made, and say what became of it. */
  const abandon = async (
    step: string,
    cause: unknown,
  ): Promise<ScheduleBatchResult> => {
    logger.error(`createScheduledBatch ${step} failed`, toLoggableError(cause instanceof Error ? cause.message : cause), { accountId });
    const { kept, failed } = await rollbackCreatedScheduledBatch({
      supabase,
      contentItemIds: insertedItems.map((i) => i.id),
      releaseStatus: (id) => releaseStatus(insertedItems.findIndex((item) => item.id === id)),
      accountId,
      campaignId,
      deleteCampaign: createdCampaign,
    });
    if (failed) return { error: SCHEDULE_MESSAGES.unknownOutcome, partial: true };
    if (!kept.length) return { error: SCHEDULE_MESSAGES.scheduleFailed };
    // Name what was kept, so only the rest is made again.
    const named = insertedItems.flatMap((inserted, position) => {
      if (!kept.includes(inserted.id)) return [];
      const made = slotPlatformIndex[position]!;
      const when = slotCopies[made.slotIdx]!.scheduledAt;
      return [`${PLATFORM_LABELS[made.platform]}, ${when ? formatUkShortDateTime(when) : 'now'}`];
    });
    return {
      error: `${SCHEDULE_MESSAGES.partlySending} Kept: ${named.join('; ')}. ${SCHEDULE_MESSAGES.checkPlanner}`,
      partial: true,
    };
  };

  if (variantError) return abandon('variant insert', variantError);

  // Insert content_media_attachments for v2 compatibility. Attachments are keyed
  // per content item and every content item has a placement, so they follow the
  // same per-placement media as the variant above. Otherwise a story item's
  // planner thumbnail and library reference count would claim images the story
  // will never publish.
  const attachmentRows: Record<string, unknown>[] = [];
  insertedItems.forEach((item, index) => {
    const { slotIdx, placement } = slotPlatformIndex[index];
    const itemMedia = resolvePlacementMedia(resolveSlotMedia(slotCopies[slotIdx]), placement);
    itemMedia.forEach((mediaId, mi) => {
      attachmentRows.push({
        content_item_id: item.id,
        media_id: mediaId,
        position: mi,
      });
    });
  });

  if (attachmentRows.length > 0) {
    // The attachment table still points at the old library table. A failure here
    // is left to the insert below to report.
    try {
      await ensureLibraryCopies(createServiceSupabaseClient(), accountId, attachmentRows.map((row) => row.media_id as string));
    } catch (error) {
      logger.error('createScheduledBatch library copy failed', toLoggableError(error), { accountId });
    }
    const { error: attachError } = await supabase
      .from('content_media_attachments')
      .insert(attachmentRows);

    if (attachError) return abandon('media attachment insert', attachError);
  }

  // Everything is written: release it, so posts become due only once the whole
  // batch exists. A campaign made here is released by its id in one statement
  // (two when the statuses differ); otherwise by post id, in chunks.
  const releases = new Map<'scheduled' | 'queued', number[]>();
  insertedItems.forEach((_, position) => {
    const status = releaseStatus(position);
    releases.set(status, [...(releases.get(status) ?? []), position]);
  });
  for (const [status, positions] of releases) {
    const update = () => supabase.from('content_items').update({ status }).eq('account_id', accountId).eq('status', 'draft');
    const requests = createdCampaign && campaignId
      ? [() => {
          const whole = update().eq('campaign_id', campaignId);
          return releases.size > 1
            ? whole.in('platform', [...new Set(positions.map((position) => slotPlatformIndex[position]!.platform))])
            : whole;
        }]
      : chunks(positions.map((position) => insertedItems[position]!.id)).map((ids) => () => update().in('id', ids));
    let moved = 0;
    for (const request of requests) {
      const { data: released, error: releaseError } = await request().select('id');
      if (releaseError) return abandon('release', releaseError);
      moved += released?.length ?? 0;
    }
    // A post left as a draft would never be sent, so every row must have moved.
    if (moved !== positions.length) return abandon('release', 'not every post was released');
  }

  // Enqueue publish jobs for ALL modes: enqueueAndDispatch handles
  // future vs immediate scheduling internally (PUB-03)
  for (const [index, item] of insertedItems.entries()) {
    const { slotIdx, platform, placement } = slotPlatformIndex[index];
    // Never a publish job for a post the app sends itself: the platform-send
    // cron picks it up from the scheduled content item.
    if (isSendPlatform(platform)) continue;
    const slot = slotCopies[slotIdx];
    const scheduledAt = slot.scheduledAt
      ? new Date(slot.scheduledAt)
      : new Date();

    try {
      await enqueueAndDispatch({
        contentItemId: item.id,
        accountId,
        platform,
        scheduledAt,
        placement,
      });
    } catch (publishError) {
      // The posts are released, so they stay: the sender makes a missing job itself.
      logger.error('createScheduledBatch publish job not made; the sender will make it', toLoggableError(publishError instanceof Error ? publishError.message : publishError), {
        accountId,
        contentItemId: item.id,
      });
    }
  }

  return {
    success: true,
    contentItemIds: insertedItems.map((item) => item.id),
    campaignId: campaignId ?? undefined,
    placements,
  };
}
