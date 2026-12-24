"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { DateTime } from "luxon";

import { enqueueAndDispatch } from "@/lib/publishing/queue";
import { getPublishReadinessIssues } from "@/lib/publishing/preflight";
import { canTransition } from "@/lib/publishing/state-machine";
import { evaluateTemporalDrift, type TemporalDriftResult } from "@/lib/publishing/temporal-drift";
import { requireAuthContext } from "@/lib/auth/server";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { beforePromotionWindow, promotionWindowMessage, storedPromotionWindow } from "@/lib/management-app/promotion-window";
import { validateBannerText } from "@/lib/banner/text";
import { listMediaAssets } from "@/lib/library/data";
import { isSchemaMissingError } from "@/lib/supabase/errors";
import { formatUkDateTime, formatUkShortDateTime } from "@/lib/utils/date";
import { requireEntitledContext } from "@/lib/billing/entitlement-server";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import { findContentCoveringFixture } from "@/lib/tournament/content-freshness";
import type { ContentStatus } from "@/types/content";

import { coveredFixtureIds } from "../../../../supabase/functions/_shared/tournament-roundup";
import { CREATABLE_PLATFORMS, isBlockedPlatform } from '@/lib/platforms/registry';
import type { CreatablePlatform, Platform } from '@/lib/platforms/registry';
import { retryPlatformSendJob } from '@/lib/platform-send/data';
import { isSendPlatform } from '@/lib/platform-send/model';
import { sendMediaProblem } from '@/lib/publishing/send-media';
import { readSendJobForSchedule } from '@/lib/platform-send/planner';
import {
  assertEditable,
  claimForEdit,
  EDIT_REFUSALS,
  isLeftUnconfirmedJob,
  EDITABLE_CONTENT_STATUSES,
  readPublishJobs,
  SENDING_JOB_STATUSES,
  SENT_JOB_STATUSES,
  sendingRefusal,
  UNCONFIRMED_LEFT_ERROR_CODE,
  UNSENT_JOB_STATUSES,
  type PublishJobState,
} from '@/lib/content/assert-editable';
import { ID_CHUNK, postIdsWithSentJobs } from '@/lib/content/sent-posts';
import { jobToRearm, rearmPublishJob } from '@/lib/content/publish-job-rearm';
import { hasTimePassed, metaCaptionLimitIssues, metaFeedMediaIssues, POST_MESSAGES } from '@/lib/publishing/post-rules';
import { isMetaPlatform } from '@/lib/platforms/registry';

const logger = createLogger("planner");

/** Plain words for the owner (tasks/SPEC-plain-error-messages.md); the detail goes to the log. */
const BANNER_SAVE_FAILED = "We could not save the date strip settings. Please try again.";

const approveSchema = z.object({
  contentId: z.string().uuid(),
  confirmResend: z.boolean().optional(),
});

const dismissSchema = z.object({
  notificationId: z.string().uuid(),
});

const deleteSchema = z.object({
  contentId: z.string().uuid(),
  // The post page's "Cancel this post" promises the post will not go out, so it
  // refuses a post that is already being sent or has been sent.
  onlyIfUnpublished: z.boolean().optional(),
});

const archiveFailureSchema = z.object({
  contentId: z.string().uuid(),
});

const restoreSchema = z.object({
  contentId: z.string().uuid(),
});

const permanentDeleteSchema = z.object({
  contentId: z.string().uuid(),
});

const permanentDeleteAllSchema = z.object({});

const updateMediaSchema = z.object({
  contentId: z.string().uuid(),
  media: z
    .array(
      z.object({
        assetId: z.string().uuid(),
      }),
    )
    .min(1, "At least one media asset required"),
});

const loadPlannerMediaLibrarySchema = z
  .object({
    includeAssetIds: z.array(z.string().uuid()).optional().default([]),
  })
  .optional();

const updateBodySchema = z.object({
  contentId: z.string().uuid(),
  body: z.string().max(10_000, "Keep the post under 10k characters"),
  /** The caption the owner started from: a save over a different one is refused. */
  baseBody: z.string().optional(),
});

/** Line endings and outer space do not count as a change. */
const comparableCaption = (value: string): string => value.replace(/\r\n/g, "\n").trim();

const updateScheduleSchema = z.object({
  contentId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Provide a date in YYYY-MM-DD format"),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Provide a time in HH:MM format"),
  confirmResend: z.boolean().optional(),
});

const createSchema = z.object({
  platform: z.enum(CREATABLE_PLATFORMS),
  placement: z.enum(["feed", "story"]),
});

const publishNowSchema = z.object({
  contentId: z.string().uuid(),
  confirmResend: z.boolean().optional(),
});

/** Sent back with `needsResendConfirm`: the screen asks, then calls again with `confirmResend`. */
const RESEND_REFUSAL =
  "This post may already be out. Check the page first: sending it again will post it twice.";

const PUBLISH_NOW_REFUSALS: Partial<Record<string, string>> = {
  draft: "Approve this draft before publishing it.",
  review: "Approve this post before publishing it.",
  approved: "This post is already set to go out at its scheduled time.",
  queued: "This post is already queued to go out.",
  publishing: "This post is being published now.",
  published: "This post has already been published.",
  posted: "This post has already been published.",
};

const POST_GONE = "That post could not be found. Refresh the planner and try again.";
const JOB_BEING_SENT_MESSAGE = "This post is being sent right now. Wait a minute, then check the planner.";

const APPROVE_PAST_TIME = `${POST_MESSAGES.timePassed} Move the post, then approve it.`;
const RESTORED_AS_DRAFT = `Its time has passed, so it came back as a draft. Choose a new time, then approve it.`;
/** The sender's code for a job it refused because the post was hidden or a draft. */
const REFUSED_JOB_CODE = "CONTENT_NOT_PUBLISHABLE";
/** Trashed posts read at a time. */
const TRASH_PAGE = 500;
/** Statuses a post may be deleted from: anything but one being sent. */
const DELETABLE_CONTENT_STATUSES = [...EDITABLE_CONTENT_STATUSES, "review", "approved", "posted", "published"];

/**
 * Why the post may not be changed right now, reading whichever jobs its
 * platform uses. Throws when a lookup fails, so nothing is written blind.
 */
async function editRefusal({
  supabase,
  accountId,
  contentId,
  content,
}: {
  supabase: SupabaseClient;
  accountId: string;
  contentId: string;
  content: { status: string; deleted_at?: string | null; platform?: string | null };
}): Promise<string | null> {
  if (isSendPlatform(content.platform as Platform)) {
    const basic = assertEditable(content);
    if (basic) return basic;
    const { refusal } = await readSendJobForSchedule(accountId, contentId, supabase);
    return refusal;
  }
  return assertEditable({ ...content, jobs: await readPublishJobs(supabase, contentId) });
}

/** After a write: did the sender take the post while it was being saved? */
async function sendStartedSince(
  args: Parameters<typeof editRefusal>[0],
): Promise<boolean> {
  if (isSendPlatform(args.content.platform as Platform)) {
    const { refusal } = await readSendJobForSchedule(args.accountId, args.contentId, args.supabase);
    return Boolean(refusal);
  }
  const jobs = await readPublishJobs(args.supabase, args.contentId);
  return jobs.some((job) => SENDING_JOB_STATUSES.includes(job.status) || SENT_JOB_STATUSES.includes(job.status));
}

const SLOT_INCREMENT_MINUTES = 30;
const MINUTES_PER_DAY = 24 * 60;
const FAILURE_NOTIFICATION_CATEGORIES = [
  "publish_failed",
  "story_publish_failed",
  "publish_retry",
  "story_publish_retry",
  "publish_failed_immediate",
] as const;

/**
 * The fields that put a publish job back in the queue for a new time. The old
 * error_message and error_code go too: the failure email quotes them, so a
 * later failure would otherwise be reported with the earlier reason.
 */
function rearmedPublishJobFields(nextAttemptIso: string, nowIso: string) {
  return {
    status: "queued",
    next_attempt_at: nextAttemptIso,
    last_error: null,
    error_message: null,
    error_code: null,
    attempt: 0,
    hold_reason: null,
    resolved_at: null,
    resolution_kind: null,
    resolution_note: null,
    updated_at: nowIso,
  };
}

type PlannerMediaAssetRow = {
  id: string;
  media_type: "image" | "video";
  processed_status: string | null;
  derived_variants: Record<string, unknown> | null;
};

function getTournamentContentContext(promptContext: unknown): {
  fixtureIds: string[];
  tournamentId: string | null;
} | null {
  // A match-day round-up covers every game it lists, not only its lead fixture.
  const fixtureIds = coveredFixtureIds(promptContext);
  if (!fixtureIds.length) return null;

  const context = promptContext as Record<string, unknown>;
  return {
    fixtureIds,
    tournamentId: typeof context.tournament_id === "string" ? context.tournament_id : null,
  };
}

async function syncTournamentFixtureGeneratedState({
  supabase,
  accountId,
  promptContext,
}: {
  supabase: SupabaseClient;
  accountId: string;
  promptContext: unknown;
}): Promise<string | null> {
  const context = getTournamentContentContext(promptContext);
  if (!context) return null;

  for (const fixtureId of context.fixtureIds) {
    const activeItems = await findContentCoveringFixture(supabase, accountId, fixtureId);

    let updateQuery = supabase
      .from("tournament_fixtures")
      .update({
        content_generated: activeItems.length > 0,
        updated_at: new Date().toISOString(),
      })
      .eq("id", fixtureId);

    if (context.tournamentId) {
      updateQuery = updateQuery.eq("tournament_id", context.tournamentId);
    }

    const { error: updateError } = await updateQuery;
    if (updateError) {
      throw updateError;
    }
  }

  return context.tournamentId;
}

/**
 * First free feed slot at or after the time asked for, on the same day.
 *
 * occupiedMinutes holds wall-clock minutes of the day, so the search walks the
 * wall clock and each candidate is built with set({ hour, minute }). Adding the
 * minutes to midnight instead counts elapsed time, which is an hour out on the
 * 23-hour and 25-hour days when the clocks change.
 *
 * Spring forward: a wall-clock time that does not exist that day (01:00 to
 * 01:59 in London) comes back from set() an hour on, where it could land on a
 * taken slot, so it is skipped. Fall back: set() starts from the requested
 * slot's offset, so in the repeated hour a moved slot stays on the same side of
 * the change as the time asked for and never lands before it.
 */
function reservePlannerSlotOnSameDay({
  desiredSlot,
  timezone,
  occupiedMinutes,
}: {
  desiredSlot: DateTime;
  timezone: string;
  occupiedMinutes: Set<number>;
}) {
  const desired = desiredSlot.setZone(timezone).startOf("minute");

  for (
    let minuteOfDay = desired.hour * 60 + desired.minute;
    minuteOfDay < MINUTES_PER_DAY;
    minuteOfDay += SLOT_INCREMENT_MINUTES
  ) {
    const hour = Math.floor(minuteOfDay / 60);
    const minute = minuteOfDay % 60;
    const candidate = desired.set({ hour, minute });
    const existsThatDay = candidate.hour === hour && candidate.minute === minute;
    if (existsThatDay && !occupiedMinutes.has(minuteOfDay)) {
      return candidate;
    }
  }

  return null;
}


export async function approveDraftContent(payload: unknown) {
  const parsed = approveSchema.parse(payload);
  const { contentId, confirmResend } = parsed;
  const { supabase, accountId, features } = await requireEntitledContext('publish');

  const { data: content, error } = await supabase
    .from("content_items")
    .select("id, status, scheduled_for, account_id, placement, platform, deleted_at")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle<{
      id: string;
      status: string;
      scheduled_for: string | null;
      account_id: string;
      placement: "feed" | "story" | null;
      platform: Platform;
      deleted_at: string | null;
    }>();

  if (error) {
    throw error;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  if (content.deleted_at) {
    return { error: EDIT_REFUSALS.deleted } as const;
  }

  // A platform this brand may not publish to (switched off, or not built yet):
  // leave the post as it is.
  if (content.status !== "draft" || isBlockedPlatform(content.platform, features)) {
    revalidatePath("/planner");
    return { status: content.status, scheduledFor: content.scheduled_for ?? null } as const;
  }

  // Approving a post whose time has gone would send it at once.
  if (content.scheduled_for && hasTimePassed(content.scheduled_for)) {
    return { error: APPROVE_PAST_TIME } as const;
  }

  const readinessIssues = await getPublishReadinessIssues({
    supabase,
    accountId,
    contentId,
    // Blocked platforms were turned away above, so this one can be published.
    platform: content.platform as CreatablePlatform,
    placement: content.placement ?? "feed",
  });

  if (readinessIssues.length) {
    return { error: readinessIssues.map((issue) => issue.message).join(" ") } as const;
  }

  const scheduledFor = content.scheduled_for ? new Date(content.scheduled_for) : null;
  const nowIso = new Date().toISOString();

  if (isSendPlatform(content.platform)) {
    return approveAppSentPost({ supabase, accountId, contentId, scheduledIso: scheduledFor?.toISOString() ?? null, nowIso });
  }

  // Approval is where a draft's publish job is armed; rescheduling a draft
  // never arms one. A job stopped while the post was a draft goes back in the
  // queue at the approved time, or the post would sit "scheduled" and never go.
  // The jobs are read before anything is written, so a failed lookup leaves
  // the draft as it was and pressing approve again simply retries.
  const jobs = await readPublishJobs(supabase, contentId);
  // A draft whose job is under way or done must not be armed, or reported as scheduled.
  const jobRefusal = assertEditable({ status: content.status, jobs });
  if (jobRefusal) {
    return { error: jobRefusal } as const;
  }
  if (!confirmResend && jobs.some(isLeftUnconfirmedJob)) {
    return { error: RESEND_REFUSAL, needsResendConfirm: true } as const;
  }
  const target = jobToRearm(jobs);

  // The post becomes "scheduled" before its job is armed: the publish worker
  // refuses a job whose post is not scheduled (CONTENT_NOT_PUBLISHABLE).
  const { data: approved, error: updateError } = await supabase
    .from("content_items")
    .update({ status: "scheduled", updated_at: nowIso })
    .eq("id", contentId)
    .eq("account_id", accountId)
    .eq("status", "draft")
    .is("deleted_at", null)
    .select("id");

  if (updateError) {
    throw updateError;
  }
  if (!approved?.length) {
    return { error: EDIT_REFUSALS.changed } as const;
  }

  let taken = false;
  try {
    if (target) {
      // No row means the sender has the job, so the post stays as it is.
      const dueIso = (scheduledFor ?? new Date()).toISOString();
      taken = !(await rearmPublishJob(supabase, target, rearmedPublishJobFields(dueIso, nowIso)));
    } else if (!jobs.length) {
      const { data: variantRow, error: variantError } = await supabase
        .from("content_variants")
        .select("id")
        .eq("content_item_id", contentId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle<{ id: string }>();

      if (variantError) {
        throw variantError;
      }

      if (!variantRow) {
        throw new Error("Variant missing for content item");
      }

      await enqueueAndDispatch({
        contentItemId: contentId,
        accountId,
        platform: content.platform,
        placement: content.placement ?? "feed",
        scheduledAt: scheduledFor ?? new Date(),
      });
    }
  } catch (armError) {
    // Put the post back to draft so it is not left "scheduled" with no job
    // (a later approve skips anything that is no longer a draft). Best
    // effort: the original error is what the owner is shown.
    const { error: revertError } = await supabase
      .from("content_items")
      .update({ status: "draft", updated_at: new Date().toISOString() })
      .eq("id", contentId)
      .eq("account_id", accountId)
      .eq("status", "scheduled");
    if (revertError) {
      console.error("[planner] could not put a post back to draft after a failed approval", revertError);
    }
    throw armError;
  }
  if (taken) {
    return { error: EDIT_REFUSALS.sending } as const;
  }

  return announceApproval(supabase, accountId, contentId, scheduledFor ? scheduledFor.toISOString() : null);
}

async function announceApproval(
  supabase: SupabaseClient,
  accountId: string,
  contentId: string,
  scheduledIso: string | null,
): Promise<{ status: "scheduled"; scheduledFor: string | null }> {
  const { error: notificationError } = await supabase
    .from("notifications")
    .insert({
      account_id: accountId,
      category: "content_approved",
      // The owner did this themselves, so it is history and not something new to read.
      read_at: new Date().toISOString(),
      message: scheduledIso
        ? `Draft approved and scheduled for ${formatUkDateTime(scheduledIso)}`
        : "Draft approved and queued to publish",
      metadata: {
        contentId,
        scheduledFor: scheduledIso,
      },
    });

  if (notificationError) {
    console.error("[planner] failed to insert approval notification", notificationError);
  }

  revalidatePath("/planner");

  return {
    status: "scheduled" as const,
    scheduledFor: scheduledIso,
  };
}

/**
 * Approval for a post the app sends itself: it only needs to be scheduled with
 * a time. No publish_jobs row, ever. A send that failed before is queued again.
 */
async function approveAppSentPost({
  supabase,
  accountId,
  contentId,
  scheduledIso,
  nowIso,
}: {
  supabase: SupabaseClient;
  accountId: string;
  contentId: string;
  scheduledIso: string | null;
  nowIso: string;
}) {
  const { job, refusal } = await readSendJobForSchedule(accountId, contentId, supabase);
  if (refusal) {
    return { error: refusal } as const;
  }

  const { data: approved, error: updateError } = await supabase
    .from("content_items")
    .update({ status: "scheduled", scheduled_for: scheduledIso ?? nowIso, updated_at: nowIso })
    .eq("id", contentId)
    .eq("account_id", accountId)
    .eq("status", "draft")
    .is("deleted_at", null)
    .select("id");

  if (updateError) {
    throw updateError;
  }
  if (!approved?.length) {
    return { error: EDIT_REFUSALS.changed } as const;
  }

  if (job?.state === "failed") {
    const retried = await retryPlatformSendJob(accountId, job.id, { db: supabase });
    if (retried.error) {
      return { error: retried.error } as const;
    }
  }

  return announceApproval(supabase, accountId, contentId, scheduledIso);
}

/** The Retry button on a post the app sends itself (failed or unconfirmed). */
export async function retryPlannerSend(payload: unknown): Promise<{ success?: boolean; error?: string }> {
  const { contentId } = publishNowSchema.parse(payload);
  const { supabase, accountId, features } = await requireEntitledContext('publish');

  const { data: content, error } = await supabase
    .from("content_items")
    .select("id, platform")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .is("deleted_at", null)
    .maybeSingle<{ id: string; platform: Platform }>();

  if (error) {
    return { error: "The post could not be queued again. Please try again." };
  }
  if (!content || !isSendPlatform(content.platform) || isBlockedPlatform(content.platform, features)) {
    return { error: "This post cannot be retried." };
  }

  const { job } = await readSendJobForSchedule(accountId, contentId, supabase);
  if (!job) {
    return { error: "This post has nothing to retry." };
  }

  const result = await retryPlatformSendJob(accountId, job.id, { db: supabase });
  revalidatePath(`/planner/${contentId}`);
  revalidatePath("/planner");
  return result;
}

export async function dismissPlannerNotification(payload: unknown) {
  const { notificationId } = dismissSchema.parse(payload);
  const { supabase, accountId } = await requireAuthContext();

  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from("notifications")
    .update({ read_at: nowIso, dismissed_at: nowIso })
    .eq("id", notificationId)
    .eq("account_id", accountId);

  if (error) {
    throw error;
  }

  revalidatePath("/planner");

  return {
    ok: true as const,
    notificationId,
    readAt: nowIso,
  };
}

export async function deletePlannerContent(payload: unknown) {
  const { contentId, onlyIfUnpublished } = deleteSchema.parse(payload);
  const { supabase, accountId } = await requireAuthContext();

  const { data: content, error: contentFetchError } = await supabase
    .from("content_items")
    .select("id, account_id, status, scheduled_for, placement, platform, deleted_at, prompt_context")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (contentFetchError) {
    throw contentFetchError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  if (content.deleted_at) {
    // Already so, from another tab or device: the screen asking is out of date.
    revalidatePath("/planner");
    const tournamentId = await syncTournamentFixtureGeneratedState({
      supabase,
      accountId,
      promptContext: content.prompt_context,
    });
    if (tournamentId) {
      revalidatePath(`/tournaments/${tournamentId}`);
    }

    return {
      ok: true as const,
      contentId,
      deletedAt: content.deleted_at,
      posted: content.status === "posted" || content.status === "published",
    };
  }

  // A post that is being sent cannot be taken back by any button. A sent one
  // can be hidden, but not "cancelled". LinkedIn and Pinterest have no publish
  // job: their send job says whether the post is out, or may be.
  let posted = content.status === "posted" || content.status === "published";
  // Jobs that may record a send, so are never removed with the post.
  let recordIds: string[] = [];
  if (isSendPlatform(content.platform)) {
    if (content.status === "publishing") {
      return { error: EDIT_REFUSALS.sending } as const;
    }
    const { job, refusal } = await readSendJobForSchedule(accountId, contentId, supabase);
    if (refusal && (onlyIfUnpublished || job?.state === "sending")) {
      return { error: refusal } as const;
    }
    posted = posted || job?.state === "sent";
  } else {
    const jobs = await readPublishJobs(supabase, contentId);
    const refusal = sendingRefusal(jobs) ?? (content.status === "publishing" ? EDIT_REFUSALS.sending : null);
    if (refusal) {
      return { error: refusal } as const;
    }
    recordIds = jobs.filter((job) => job.error_code === UNCONFIRMED_LEFT_ERROR_CODE).map((job) => job.id);
    posted = posted || jobs.some((job) => SENT_JOB_STATUSES.includes(job.status));
  }
  if (onlyIfUnpublished && posted) {
    return { error: EDIT_REFUSALS.sent } as const;
  }

  const deletedAtIso = new Date().toISOString();

  const { data: deletedRows, error: updateError } = await supabase
    .from("content_items")
    .update({ deleted_at: deletedAtIso, updated_at: deletedAtIso })
    .eq("id", contentId)
    .eq("account_id", accountId)
    .in("status", onlyIfUnpublished ? [...EDITABLE_CONTENT_STATUSES] : DELETABLE_CONTENT_STATUSES)
    .is("deleted_at", null)
    .select("id");

  if (updateError) {
    throw updateError;
  }
  if (!deletedRows?.length) {
    return { error: EDIT_REFUSALS.changed } as const;
  }

  // Only jobs that have sent nothing go. The record of a sent post is kept.
  let removal = supabase
    .from("publish_jobs")
    .delete()
    .eq("content_item_id", contentId)
    .in("status", [...UNSENT_JOB_STATUSES]);
  if (recordIds.length) {
    removal = removal.not("id", "in", `(${recordIds.join(",")})`);
  }
  const { error: jobError } = await removal;

  if (jobError) {
    throw jobError;
  }

  // The sender may have taken the post between the read and the delete: then it
  // is going out, so it is put back.
  const putBack = async (): Promise<void> => {
    const { error: undoError } = await supabase
      .from("content_items")
      .update({ deleted_at: null, updated_at: new Date().toISOString() })
      .eq("id", contentId)
      .eq("account_id", accountId);
    if (undoError) {
      throw undoError;
    }
  };
  if (isSendPlatform(content.platform)) {
    const { job } = await readSendJobForSchedule(accountId, contentId, supabase);
    if (job?.state === "sending" || (onlyIfUnpublished && job?.state === "sent")) {
      await putBack();
      return { error: job.state === "sent" ? EDIT_REFUSALS.sent : EDIT_REFUSALS.sending } as const;
    }
  } else {
    const remaining = await readPublishJobs(supabase, contentId);
    if (sendingRefusal(remaining)) {
      await putBack();
      // The sender may have refused the post while it was hidden: queue it again.
      const after = await readPublishJobs(supabase, contentId);
      const refused = after.find((job) => job.status === "failed" && job.error_code === REFUSED_JOB_CODE);
      if (refused && content.status !== "publishing" && !sendingRefusal(after)) {
        const dueIso = content.scheduled_for ?? new Date().toISOString();
        await rearmPublishJob(supabase, refused, rearmedPublishJobFields(dueIso, new Date().toISOString()));
        return { error: EDIT_REFUSALS.changed } as const;
      }
      return { error: sendingRefusal(after) ?? EDIT_REFUSALS.sending } as const;
    }
  }

  const tournamentId = await syncTournamentFixtureGeneratedState({
    supabase,
    accountId,
    promptContext: content.prompt_context,
  });

  const { error: notificationError } = await supabase
    .from("notifications")
    .insert({
      account_id: accountId,
      category: "content_deleted",
      // The owner did this themselves, so it is history and not something new to read.
      read_at: new Date().toISOString(),
      message: "Post moved to trash",
      metadata: {
        contentId,
      },
    });

  if (notificationError) {
    console.error("[planner] failed to insert delete notification", notificationError);
  }

  revalidatePath("/planner");
  revalidatePath("/planner/trash");
  revalidatePath("/planner/drafts");
  revalidatePath("/library");
  if (tournamentId) {
    revalidatePath(`/tournaments/${tournamentId}`);
  }

  return {
    ok: true as const,
    contentId,
    deletedAt: deletedAtIso,
    posted,
  };
}

export async function archivePlannerFailure(payload: unknown) {
  const { contentId } = archiveFailureSchema.parse(payload);
  const { supabase, accountId } = await requireAuthContext();

  const { data: content, error: contentFetchError } = await supabase
    .from("content_items")
    .select("id, account_id, status, deleted_at, prompt_context")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle<{
      id: string;
      account_id: string;
      status: string;
      deleted_at: string | null;
      prompt_context: unknown;
    }>();

  if (contentFetchError) {
    throw contentFetchError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  if (content.status !== "failed") {
    return { error: "Only failed posts can be archived from this action." } as const;
  }

  const unanswered = sendingRefusal(await readPublishJobs(supabase, contentId));
  if (unanswered) {
    return { error: unanswered } as const;
  }

  const nowIso = new Date().toISOString();

  if (!content.deleted_at) {
    const { error: contentUpdateError } = await supabase
      .from("content_items")
      .update({ deleted_at: nowIso, updated_at: nowIso })
      .eq("id", contentId)
      .eq("account_id", accountId);

    if (contentUpdateError) {
      throw contentUpdateError;
    }
  }

  const { error: jobUpdateError } = await supabase
    .from("publish_jobs")
    .update({
      resolved_at: nowIso,
      resolution_kind: "user_archived_failure",
      resolution_note: "Archived from planner failure review.",
      next_attempt_at: null,
      updated_at: nowIso,
    })
    .eq("content_item_id", contentId)
    .eq("account_id", accountId)
    .eq("status", "failed")
    .is("resolved_at", null);

  if (jobUpdateError) {
    throw jobUpdateError;
  }

  const { error: notificationUpdateError } = await supabase
    .from("notifications")
    .update({ read_at: nowIso, dismissed_at: nowIso })
    .eq("account_id", accountId)
    .in("category", [...FAILURE_NOTIFICATION_CATEGORIES])
    .filter("metadata->>contentId", "eq", contentId);

  if (notificationUpdateError) {
    throw notificationUpdateError;
  }

  const tournamentId = await syncTournamentFixtureGeneratedState({
    supabase,
    accountId,
    promptContext: content.prompt_context,
  });

  const { error: insertNotificationError } = await supabase
    .from("notifications")
    .insert({
      account_id: accountId,
      category: "content_failure_archived",
      // The owner did this themselves, so it is history and not something new to read.
      read_at: new Date().toISOString(),
      message: "Failed post archived",
      metadata: { contentId },
    });

  if (insertNotificationError) {
    console.error("[planner] failed to insert archive failure notification", insertNotificationError);
  }

  revalidatePath("/planner");
  revalidatePath(`/planner/${contentId}`);
  if (tournamentId) {
    revalidatePath(`/tournaments/${tournamentId}`);
  }

  return {
    ok: true as const,
    contentId,
    archivedAt: nowIso,
  };
}

export async function updatePlannerContentMedia(payload: unknown) {
  const { contentId, media } = updateMediaSchema.parse(payload);
  if (!media.length) {
    return { error: "Attach at least one media asset" } as const;
  }

  const { supabase, accountId } = await requireEntitledContext('create');

  const { data: content, error: fetchError } = await supabase
    .from("content_items")
    .select("id, account_id, placement, status, platform, deleted_at")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle<{ id: string; account_id: string; placement: "feed" | "story"; status: string; platform: string | null; deleted_at: string | null }>();

  if (fetchError) {
    throw fetchError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  const refusal = await editRefusal({ supabase, accountId, contentId, content });
  if (refusal) {
    return { error: refusal };
  }

  const mediaIds = Array.from(new Set(media.map((item) => item.assetId)));

  // Assets already attached to this post are allowed through validation even if
  // they were later hidden or are no longer "ready" — the owner must be able to
  // keep or remove media that is currently on the post. Only newly-added assets
  // are held to the ready/library checks.
  const { data: currentVariant, error: currentVariantError } = await supabase
    .from("content_variants")
    .select("media_ids")
    .eq("content_item_id", contentId)
    .maybeSingle<{ media_ids: string[] | null }>();

  if (currentVariantError) {
    throw currentVariantError;
  }

  const alreadyAttachedIds = new Set(currentVariant?.media_ids ?? []);
  const newlyAttachedIds = mediaIds.filter((id) => !alreadyAttachedIds.has(id));

  const { data: assets, error: assetError } = await supabase
    .from("media_assets")
    .select("id, media_type, processed_status, derived_variants")
    .eq("account_id", accountId)
    .in("id", mediaIds)
    .returns<PlannerMediaAssetRow[]>();

  if (assetError) {
    throw assetError;
  }

  const assetById = new Map((assets ?? []).map((asset) => [asset.id, asset]));
  if (assetById.size !== mediaIds.length) {
    return { error: "Some media assets do not belong to this account." } as const;
  }

  for (const assetId of mediaIds) {
    if (alreadyAttachedIds.has(assetId)) {
      continue;
    }
    const asset = assetById.get(assetId);
    if (asset?.processed_status !== "ready") {
      return { error: "Select ready media assets only." } as const;
    }
  }

  // LinkedIn's and Pinterest's own media rules. Returned, not thrown, so the owner sees the reason.
  if (isSendPlatform(content.platform)) {
    const problem = sendMediaProblem(content.platform, mediaIds.map((id) => assetById.get(id)?.media_type));
    if (problem) return { error: problem };
  }

  if (content.placement === "story") {
    if (mediaIds.length !== 1) {
      return { error: "Stories require exactly one media attachment" } as const;
    }

    const asset = assetById.get(mediaIds[0]);
    if (!asset || asset.media_type !== "image") {
      return { error: "Stories support images only" } as const;
    }

    const storyVariant = asset.derived_variants?.story;
    if (typeof storyVariant !== "string" || !storyVariant.length) {
      return { error: "Selected media is still processing story derivatives. Try again once ready." } as const;
    }
  }

  if (content.placement !== "story" && isMetaPlatform(content.platform as Platform)) {
    const [issue] = metaFeedMediaIssues(mediaIds.map((id) => assetById.get(id)?.media_type));
    if (issue) return { error: issue.message };
  }

  let canWriteAttachments = true;
  const { data: libraryRows, error: libraryError } = await supabase
    .from("media_library")
    .select("id")
    .eq("account_id", accountId)
    .in("id", mediaIds)
    .returns<Array<{ id: string }>>();

  if (libraryError) {
    if (isSchemaMissingError(libraryError)) {
      canWriteAttachments = false;
    } else {
      throw libraryError;
    }
  }

  const librarySet = new Set((libraryRows ?? []).map((row) => row.id));
  if (canWriteAttachments && newlyAttachedIds.some((id) => !librarySet.has(id))) {
    return { error: "Some media assets are not ready for planner attachments." } as const;
  }

  if (!(await claimForEdit(supabase, accountId, contentId))) {
    return { error: EDIT_REFUSALS.changed };
  }

  const { error: variantError } = await supabase
    .from("content_variants")
    .upsert(
      {
        content_item_id: contentId,
        media_ids: mediaIds,
      },
      { onConflict: "content_item_id" },
    );

  if (variantError) {
    throw variantError;
  }

  if (canWriteAttachments) {
    const { error: deleteAttachmentsError } = await supabase
      .from("content_media_attachments")
      .delete()
      .eq("content_item_id", contentId);

    if (deleteAttachmentsError) {
      if (isSchemaMissingError(deleteAttachmentsError)) {
        canWriteAttachments = false;
      } else {
        throw deleteAttachmentsError;
      }
    }
  }

  if (canWriteAttachments) {
    const { error: insertAttachmentsError } = await supabase
      .from("content_media_attachments")
      .insert(
        mediaIds
          .filter((mediaId) => librarySet.has(mediaId))
          .map((mediaId, position) => ({
            content_item_id: contentId,
            media_id: mediaId,
            position,
          })),
      );

    if (insertAttachmentsError && !isSchemaMissingError(insertAttachmentsError)) {
      throw insertAttachmentsError;
    }
  }

  // Banners are derived at publish time, so changing media no longer requires
  // resetting any persisted banner state.

  if (await sendStartedSince({ supabase, accountId, contentId, content })) {
    return { error: EDIT_REFUSALS.startedWhileSaving };
  }

  revalidatePath(`/planner/${contentId}`);
  revalidatePath("/planner");

  return {
    ok: true as const,
    contentId,
    mediaIds,
  };
}

export async function loadPlannerMediaLibrary(input?: unknown) {
  const options = loadPlannerMediaLibrarySchema.parse(input) ?? { includeAssetIds: [] };
  return listMediaAssets({
    excludeTags: ["Tournament"],
    includeAssetIds: options.includeAssetIds,
  });
}

export async function restorePlannerContent(payload: unknown) {
  const { contentId } = restoreSchema.parse(payload);
  const { supabase, accountId } = await requireEntitledContext('create');

  const { data: content, error: contentFetchError } = await supabase
    .from("content_items")
    .select("id, account_id, status, scheduled_for, placement, platform, deleted_at, prompt_context")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (contentFetchError) {
    throw contentFetchError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  if (!content.deleted_at) {
    // Already so, from another tab or device: the screen asking is out of date.
    revalidatePath("/planner");
    const tournamentId = await syncTournamentFixtureGeneratedState({
      supabase,
      accountId,
      promptContext: content.prompt_context,
    });
    if (tournamentId) {
      revalidatePath(`/tournaments/${tournamentId}`);
    }

    return {
      ok: true as const,
      status: content.status,
      scheduledFor: content.scheduled_for ?? null,
      notice: null,
    };
  }

  const nowIso = new Date().toISOString();

  // A restored post must not go out late or half ready: anything that would be
  // queued again is checked first, and comes back as a draft if it cannot go.
  // Every lookup happens before the write, so a failed one changes nothing.
  let status: string = content.status;
  let notice: string | null = null;
  let jobs: PublishJobState[] = [];
  // Whether a job may be queued again: never for a post being sent, sent or unanswered.
  let mayQueue = false;
  // Going back in the queue, so the owner is told when it will be posted.
  let postsAgain = false;
  if (content.status === "scheduled" || content.status === "queued") {
    let sent = false;
    if (isSendPlatform(content.platform)) {
      const { job } = await readSendJobForSchedule(accountId, contentId, supabase);
      sent = job?.state === "sent" || job?.state === "sending" || job?.state === "uncertain";
    } else {
      jobs = await readPublishJobs(supabase, contentId);
      sent = Boolean(sendingRefusal(jobs)) || jobs.some(
        (job) => SENT_JOB_STATUSES.includes(job.status) || job.error_code === UNCONFIRMED_LEFT_ERROR_CODE,
      );
    }
    if (!sent) {
      if (content.scheduled_for && hasTimePassed(content.scheduled_for)) {
        status = "draft";
        notice = RESTORED_AS_DRAFT;
      } else {
        const issues = await getPublishReadinessIssues({
          supabase,
          accountId,
          contentId,
          platform: content.platform as CreatablePlatform,
          placement: content.placement ?? "feed",
          alreadyApproved: true,
        });
        if (issues.length) {
          status = "draft";
          notice = `It came back as a draft. ${issues.map((issue) => issue.message).join(" ")}`;
        } else {
          mayQueue = !isSendPlatform(content.platform);
          postsAgain = true;
        }
      }
    }
  }

  const { data: restoredRows, error: updateError } = await supabase
    .from("content_items")
    .update({ deleted_at: null, updated_at: nowIso, ...(status === content.status ? {} : { status }) })
    .eq("id", contentId)
    .eq("account_id", accountId)
    .eq("status", content.status)
    .not("deleted_at", "is", null)
    .select("id");

  if (updateError) {
    throw updateError;
  }
  if (!restoredRows?.length) {
    return { error: EDIT_REFUSALS.changed } as const;
  }

  // A job left behind goes back in the queue; one is made only if there is none.
  const queueing = mayQueue && status === "scheduled";
  const leftover = queueing ? jobToRearm(jobs) : null;
  if (leftover) {
    const dueIso = content.scheduled_for ?? nowIso;
    if (!(await rearmPublishJob(supabase, leftover, rearmedPublishJobFields(dueIso, nowIso)))) {
      notice = EDIT_REFUSALS.sending;
    }
  } else if (queueing && !jobs.length) {
    const { data: variantRow, error: variantError } = await supabase
      .from("content_variants")
      .select("id")
      .eq("content_item_id", contentId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string }>();

    if (variantError) {
      throw variantError;
    }

    if (!variantRow) {
      throw new Error("Variant missing for content item");
    }

    const scheduledFor = content.scheduled_for ? new Date(content.scheduled_for) : null;

    await enqueueAndDispatch({
      contentItemId: contentId,
      accountId,
      platform: content.platform,
      placement: content.placement ?? "feed",
      scheduledAt: scheduledFor ?? new Date(),
    });
  }

  if (postsAgain && !notice && content.scheduled_for) {
    notice = `It will be posted on ${formatUkShortDateTime(content.scheduled_for)}.`;
  }

  const tournamentId = await syncTournamentFixtureGeneratedState({
    supabase,
    accountId,
    promptContext: content.prompt_context,
  });

  const { error: notificationError } = await supabase
    .from("notifications")
    .insert({
      account_id: accountId,
      category: "content_restored",
      // The owner did this themselves, so it is history and not something new to read.
      read_at: new Date().toISOString(),
      message: "Post restored from trash",
      metadata: {
        contentId,
      },
    });

  if (notificationError) {
    console.error("[planner] failed to insert restore notification", notificationError);
  }

  revalidatePath("/planner");
  revalidatePath("/planner/trash");
  revalidatePath("/planner/drafts");
  revalidatePath("/library");
  if (tournamentId) {
    revalidatePath(`/tournaments/${tournamentId}`);
  }

  return {
    ok: true as const,
    status,
    scheduledFor: content.scheduled_for ?? null,
    notice,
  };
}

const KEPT_POST_MESSAGE =
  "This post has already gone out, so its record is kept. It stays where it was posted.";

/** Trashed posts that went out, or may have: these are never deleted for good. */
async function keptPostIds(
  supabase: SupabaseClient,
  accountId: string,
  rows: Array<{ id: string; status: string }>,
): Promise<Set<string>> {
  const kept = new Set(
    rows.filter((row) => ["posted", "published", "publishing"].includes(row.status)).map((row) => row.id),
  );
  for (const id of await postIdsWithSentJobs(supabase, rows.map((row) => row.id), accountId)) kept.add(id);
  return kept;
}

export async function permanentlyDeletePlannerContent(payload: unknown) {
  const { contentId } = permanentDeleteSchema.parse(payload);
  const { supabase, accountId } = await requireAuthContext();

  const { data: content, error: contentFetchError } = await supabase
    .from("content_items")
    .select("id, account_id, status, deleted_at, prompt_context")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (contentFetchError) {
    throw contentFetchError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  if (!content.deleted_at) {
    return { error: "Only items in trash can be deleted permanently." } as const;
  }

  if ((await keptPostIds(supabase, accountId, [content])).has(contentId)) {
    return { error: KEPT_POST_MESSAGE } as const;
  }

  const { error: jobError } = await supabase
    .from("publish_jobs")
    .delete()
    .eq("content_item_id", contentId)
    .in("status", [...UNSENT_JOB_STATUSES]);

  if (jobError) {
    throw jobError;
  }

  const { error: deleteError } = await supabase
    .from("content_items")
    .delete()
    .eq("id", contentId)
    .eq("account_id", accountId)
    .not("deleted_at", "is", null);

  if (deleteError) {
    throw deleteError;
  }

  const tournamentId = await syncTournamentFixtureGeneratedState({
    supabase,
    accountId,
    promptContext: content.prompt_context,
  });

  const { error: notificationError } = await supabase
    .from("notifications")
    .insert({
      account_id: accountId,
      category: "content_deleted_permanently",
      // The owner did this themselves, so it is history and not something new to read.
      read_at: new Date().toISOString(),
      message: "Post deleted permanently",
      metadata: {
        contentId,
      },
    });

  if (notificationError) {
    console.error("[planner] failed to insert permanent delete notification", notificationError);
  }

  revalidatePath("/planner");
  revalidatePath("/planner/trash");
  revalidatePath("/planner/drafts");
  revalidatePath("/library");
  if (tournamentId) {
    revalidatePath(`/tournaments/${tournamentId}`);
  }

  return {
    ok: true as const,
    contentId,
  };
}

export async function permanentlyDeleteAllTrashedPlannerContent(payload?: unknown) {
  permanentDeleteAllSchema.parse(payload ?? {});
  const { supabase, accountId } = await requireAuthContext();

  // Read in pages: one answer holds 1,000 rows at most.
  const trashedRows: Array<{ id: string; status: string; prompt_context: unknown }> = [];
  for (let from = 0; ; from += TRASH_PAGE) {
    const { data: page, error: trashedFetchError } = await supabase
      .from("content_items")
      .select("id, status, prompt_context")
      .eq("account_id", accountId)
      .not("deleted_at", "is", null)
      .order("id", { ascending: true })
      .range(from, from + TRASH_PAGE - 1)
      .returns<Array<{ id: string; status: string; prompt_context: unknown }>>();
    if (trashedFetchError) {
      throw trashedFetchError;
    }
    trashedRows.push(...(page ?? []));
    if ((page ?? []).length < TRASH_PAGE) break;
  }

  const kept = await keptPostIds(supabase, accountId, trashedRows);
  const deletable = trashedRows.filter((row) => !kept.has(row.id));
  const contentIds = deletable.map((row) => row.id);
  if (!contentIds.length) {
    return {
      ok: true as const,
      deletedCount: 0,
      keptCount: kept.size,
    };
  }

  for (let start = 0; start < contentIds.length; start += ID_CHUNK) {
    const chunk = contentIds.slice(start, start + ID_CHUNK);
    const { error: jobError } = await supabase
      .from("publish_jobs")
      .delete()
      .in("content_item_id", chunk)
      .in("status", [...UNSENT_JOB_STATUSES]);

    if (jobError) {
      throw jobError;
    }

    const { error: deleteError } = await supabase
      .from("content_items")
      .delete()
      .eq("account_id", accountId)
      .in("id", chunk)
      .not("deleted_at", "is", null);

    if (deleteError) {
      throw deleteError;
    }
  }

  const tournamentIds = new Set<string>();
  for (const row of deletable) {
    const tournamentId = await syncTournamentFixtureGeneratedState({
      supabase,
      accountId,
      promptContext: row.prompt_context,
    });
    if (tournamentId) tournamentIds.add(tournamentId);
  }

  const { error: notificationError } = await supabase
    .from("notifications")
    .insert({
      account_id: accountId,
      category: "content_deleted_permanently",
      // The owner did this themselves, so it is history and not something new to read.
      read_at: new Date().toISOString(),
      message:
        contentIds.length === 1
          ? "1 trashed post deleted permanently"
          : `${contentIds.length} trashed posts deleted permanently`,
      metadata: {
        deletedCount: contentIds.length,
        contentIds,
      },
    });

  if (notificationError) {
    console.error("[planner] failed to insert bulk permanent delete notification", notificationError);
  }

  revalidatePath("/planner");
  revalidatePath("/planner/trash");
  revalidatePath("/planner/drafts");
  revalidatePath("/library");
  for (const tournamentId of tournamentIds) {
    revalidatePath(`/tournaments/${tournamentId}`);
  }

  return {
    ok: true as const,
    deletedCount: contentIds.length,
    keptCount: kept.size,
  };
}

export async function updatePlannerContentBody(payload: unknown) {
  const { contentId, body, baseBody } = updateBodySchema.parse(payload);
  const trimmedBody = body.trim();

  const { supabase, accountId } = await requireEntitledContext('create');

  const { data: content, error: fetchError } = await supabase
    .from("content_items")
    .select("id, account_id, placement, status, platform, deleted_at")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (fetchError) {
    throw fetchError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  const requiresBody = content.placement !== "story";
  if (requiresBody && !trimmedBody.length) {
    return { error: "Write something before saving." } as const;
  }

  const resolvedBody = requiresBody ? trimmedBody : "";

  const refusal = await editRefusal({ supabase, accountId, contentId, content });
  if (refusal) {
    return { error: refusal } as const;
  }
  if (requiresBody && isMetaPlatform(content.platform)) {
    const [issue] = metaCaptionLimitIssues(content.platform, resolvedBody);
    if (issue) return { error: issue.message } as const;
  }
  if (requiresBody && baseBody !== undefined) {
    const { data: stored, error: storedError } = await supabase
      .from("content_variants")
      .select("body")
      .eq("content_item_id", contentId)
      .maybeSingle<{ body: string | null }>();
    if (storedError) {
      throw storedError;
    }
    const currentBody = stored?.body ?? "";
    const current = comparableCaption(currentBody);
    if (current !== comparableCaption(baseBody) && current !== comparableCaption(resolvedBody)) {
      return { error: "This caption was changed somewhere else, so yours was not saved.", currentBody } as const;
    }
  }
  if (!(await claimForEdit(supabase, accountId, contentId))) {
    return { error: EDIT_REFUSALS.changed } as const;
  }

  const { data: existingVariant, error: variantFetchError } = await supabase
    .from("content_variants")
    .select("media_ids")
    .eq("content_item_id", contentId)
    .maybeSingle();

  if (variantFetchError) {
    throw variantFetchError;
  }

  if (existingVariant) {
    const { error: updateError } = await supabase
      .from("content_variants")
      .update({ body: resolvedBody })
      .eq("content_item_id", contentId);

    if (updateError) {
      throw updateError;
    }
  } else {
    const { error: insertError } = await supabase
      .from("content_variants")
      .insert({
        content_item_id: contentId,
        body: resolvedBody,
        media_ids: null,
      });

    if (insertError) {
      throw insertError;
    }
  }

  if (await sendStartedSince({ supabase, accountId, contentId, content })) {
    return { error: EDIT_REFUSALS.startedWhileSaving } as const;
  }
  const nowIso = new Date().toISOString();

  revalidatePath(`/planner/${contentId}`);
  revalidatePath("/planner");

  return {
    ok: true as const,
    contentId,
    updatedAt: nowIso,
  };
}

export async function updatePlannerContentSchedule(payload: unknown) {
  const { contentId, date, time, confirmResend } = updateScheduleSchema.parse(payload);
  const { supabase, accountId, features } = await requireEntitledContext('publish');

  const { data: content, error: contentError } = await supabase
    .from("content_items")
    .select("id, status, scheduled_for, placement, platform, campaign_id, account_id, prompt_context, deleted_at")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .maybeSingle<{ id: string; status: string; scheduled_for: string | null; placement: "feed" | "story"; platform: Platform; campaign_id: string | null; account_id: string; prompt_context: Record<string, unknown> | null; deleted_at: string | null }>();

  if (contentError) {
    throw contentError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  if (["publishing", "posted"].includes(content.status)) {
    return { error: "This post has already been processed and can no longer be rescheduled." } as const;
  }

  if (content.deleted_at) {
    return { error: EDIT_REFUSALS.deleted } as const;
  }

  if (isBlockedPlatform(content.platform, features)) {
    return { error: "This platform cannot be scheduled yet." } as const;
  }

  const { data: accountRow, error: accountError } = await supabase
    .from("accounts")
    .select("timezone")
    .eq("id", accountId)
    .maybeSingle<{ timezone: string | null }>();

  if (accountError) {
    throw accountError;
  }

  const timezone = accountRow?.timezone ?? DEFAULT_TIMEZONE;
  const desiredSlot = DateTime.fromISO(`${date}T${time}`, { zone: timezone });

  if (!desiredSlot.isValid) {
    return { error: "The provided date or time is invalid for your timezone." } as const;
  }

  const nowSlot = DateTime.now().setZone(timezone).startOf("minute");
  let desiredStart: DateTime = desiredSlot.startOf("minute");

  if (desiredStart < nowSlot) {
    return { error: "That time has already passed. Choose a future time." } as const;
  }

  // The event-order rule (tasks/SPEC-social-calendar-fill.md) still holds once a
  // post is scheduled: it may not move before the window it was created under.
  // "Publish now" comes through here too. Slot reservation below never changes
  // the day, so checking the requested day is enough.
  const promotion = storedPromotionWindow(content.prompt_context);
  if (promotion && beforePromotionWindow(desiredStart.setZone(DEFAULT_TIMEZONE).toISODate() ?? "", promotion.window)) {
    return { error: promotionWindowMessage(promotion.eventName, promotion.window) } as const;
  }

  if (content.placement !== "story") {
    const dayStartIso = desiredStart.startOf("day").toUTC().toISO();
    const dayEndIso = desiredStart.endOf("day").toUTC().toISO();
    if (!dayStartIso || !dayEndIso) {
      throw new Error("Unable to determine a valid schedule day window.");
    }

    const { data: existingRows, error: existingError } = await supabase
      .from("content_items")
      .select("scheduled_for")
      .eq("account_id", accountId)
      .eq("platform", content.platform)
      .eq("placement", "feed")
      .is("deleted_at", null)
      .neq("id", contentId)
      .gte("scheduled_for", dayStartIso)
      .lte("scheduled_for", dayEndIso)
      .returns<Array<{ scheduled_for: string | null }>>();

    if (existingError) {
      throw existingError;
    }

    const occupiedMinutes = new Set<number>();
    for (const row of existingRows ?? []) {
      if (!row.scheduled_for) continue;
      const scheduled = DateTime.fromISO(row.scheduled_for, { zone: "utc" }).setZone(timezone).startOf("minute");
      if (!scheduled.isValid) continue;
      occupiedMinutes.add(scheduled.hour * 60 + scheduled.minute);
    }

    const freeSlot = reservePlannerSlotOnSameDay({
      desiredSlot: desiredStart,
      timezone,
      occupiedMinutes,
    });
    if (!freeSlot) {
      return { error: "No open 30-minute slots remain on that day for this channel." } as const;
    }
    desiredStart = freeSlot;
  }

  const scheduledIso = desiredStart.toUTC().toISO();

  if (!scheduledIso) {
    throw new Error("Unable to determine a valid schedule time.");
  }

  const readinessIssues = await getPublishReadinessIssues({
    supabase,
    accountId,
    contentId,
    // Blocked platforms were turned away above, so this one can be published.
    platform: content.platform as CreatablePlatform,
    placement: content.placement ?? "feed",
    alreadyApproved: content.status !== "draft",
  });

  if (readinessIssues.length) {
    return { error: readinessIssues.map((issue) => issue.message).join(" ") } as const;
  }

  // Evaluated against desiredStart, the slot actually reserved above, not the
  // time that was requested: slot reservation can move a feed post by minutes,
  // and on a day boundary that changes what the copy's wording means.
  //
  // This warns and never blocks. The copy is frozen at generation while the
  // image's proximity label is recomputed at publish, so a move can leave the
  // caption saying "tomorrow" under a strip that now reads THIS FRIDAY. The
  // owner is told; the reschedule still goes through.
  const drift = await evaluateScheduleDrift({
    supabase,
    contentId,
    promptContext: content.prompt_context,
    publishAt: desiredStart,
  });

  const nowIso = new Date().toISOString();
  const isDraft = content.status === "draft";

  // A job the worker has already taken (in_progress) or sent (succeeded) must
  // never be re-armed: the worker marks the post "publishing" only after it
  // has locked the job, so the post's status alone can miss a send under way,
  // and re-arming it would publish the post a second time. Checked before
  // anything is written, so a refusal changes nothing.
  let existingJobs: PublishJobState[] = [];
  let sendJob: Awaited<ReturnType<typeof readSendJobForSchedule>>["job"] = null;
  if (isSendPlatform(content.platform)) {
    const send = await readSendJobForSchedule(accountId, contentId, supabase);
    if (send.refusal) {
      return { error: send.refusal } as const;
    }
    sendJob = send.job;
  } else {
    existingJobs = await readPublishJobs(supabase, contentId);
    const underWay = sendingRefusal(existingJobs);
    if (underWay) {
      return { error: underWay } as const;
    }
    if (existingJobs.some((job) => SENT_JOB_STATUSES.includes(job.status))) {
      return { error: "This post has already been published." } as const;
    }
    // A draft only moves, so it is asked about when it is approved.
    if (!confirmResend && content.status !== "draft" && existingJobs.some(isLeftUnconfirmedJob)) {
      return { error: RESEND_REFUSAL, needsResendConfirm: true } as const;
    }
  }

  const contentUpdate: Record<string, unknown> = {
    scheduled_for: scheduledIso,
    updated_at: nowIso,
  };

  if (!isDraft) {
    contentUpdate.status = "scheduled";
  }

  const { data: movedRows, error: updateError } = await supabase
    .from("content_items")
    .update(contentUpdate)
    .eq("id", contentId)
    .eq("account_id", accountId)
    .in("status", [...EDITABLE_CONTENT_STATUSES])
    .is("deleted_at", null)
    .select("id");

  if (updateError) {
    throw updateError;
  }
  if (!movedRows?.length) {
    return { error: EDIT_REFUSALS.changed } as const;
  }

  // A draft only moves. Its publish job is armed when it is approved
  // (approveDraftContent), at whatever time it then has. Arming one here
  // would let the publish worker send a post nobody approved.
  if (isDraft) {
    revalidatePath(`/planner/${contentId}`);
    revalidatePath("/planner");

    return {
      ok: true as const,
      scheduledFor: scheduledIso,
      timezone,
      warning: drift.stale ? drift.message : null,
      awaitingApproval: true,
    };
  }

  // A post the app sends itself has no publish job: the send job follows the
  // post's time by itself, and only a failed one needs queueing again.
  if (isSendPlatform(content.platform)) {
    if (sendJob?.state === "failed") {
      const retried = await retryPlatformSendJob(accountId, sendJob.id, { db: supabase });
      if (retried.error) {
        return { error: retried.error } as const;
      }
    }
    revalidatePath(`/planner/${contentId}`);
    revalidatePath("/planner");
    return {
      ok: true as const,
      scheduledFor: scheduledIso,
      timezone,
      warning: drift.stale ? drift.message : null,
      awaitingApproval: false,
    };
  }

  const target = jobToRearm(existingJobs);
  const rearmed = target ? await rearmPublishJob(supabase, target, rearmedPublishJobFields(scheduledIso, nowIso)) : false;

  if (existingJobs.length > 0 && !rearmed) {
    // The job changed state since it was read: the sender has just taken it.
    // Never create a second job, and put back the time the sender is working to.
    const { error: timeError } = await supabase
      .from("content_items")
      .update({ scheduled_for: content.scheduled_for, updated_at: new Date().toISOString() })
      .eq("id", contentId)
      .eq("account_id", accountId)
      .eq("scheduled_for", scheduledIso);
    if (timeError) {
      throw timeError;
    }
    if (content.status !== "scheduled") {
      const { error: statusError } = await supabase
        .from("content_items")
        .update({ status: content.status, updated_at: new Date().toISOString() })
        .eq("id", contentId)
        .eq("account_id", accountId)
        .eq("status", "scheduled");
      if (statusError) {
        throw statusError;
      }
    }
    return { error: JOB_BEING_SENT_MESSAGE } as const;
  }

  if (!rearmed) {
    const { data: variantRow, error: variantError } = await supabase
      .from("content_variants")
      .select("id")
      .eq("content_item_id", contentId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string }>();

    if (variantError) {
      throw variantError;
    }

    if (!variantRow) {
      throw new Error("Variant missing for content item");
    }

    await enqueueAndDispatch({
      contentItemId: contentId,
      accountId,
      platform: content.platform,
      placement: content.placement ?? "feed",
      scheduledAt: new Date(scheduledIso),
    });
  }

  revalidatePath(`/planner/${contentId}`);
  revalidatePath("/planner");

  return {
    ok: true as const,
    scheduledFor: scheduledIso,
    timezone,
    warning: drift.stale ? drift.message : null,
    awaitingApproval: false,
  };
}

/**
 * Send a post out now, from the single post page.
 *
 * The state machine decides eligibility: only a post that may move to
 * `queued` (scheduled or failed) can be sent now, so a draft still needs
 * approval and a published post is never sent twice. The send reuses
 * updatePlannerContentSchedule with the next whole minute, so it gets the same
 * preflight, copy drift warning and job reset as "Save schedule", and the live
 * publish worker picks it up on its next run.
 */
export async function publishPlannerContentNow(
  payload: unknown,
): Promise<Awaited<ReturnType<typeof updatePlannerContentSchedule>> | { readonly error: string }> {
  // Delegates to updatePlannerContentSchedule, which checks the entitlement
  // again: this guard must run before the status read, not only after it.
  const { contentId, confirmResend } = publishNowSchema.parse(payload);
  const { supabase, accountId } = await requireEntitledContext('publish');

  const { data: content, error: contentError } = await supabase
    .from("content_items")
    .select("id, status")
    .eq("id", contentId)
    .eq("account_id", accountId)
    .is("deleted_at", null)
    .maybeSingle<{ id: string; status: string }>();

  if (contentError) {
    throw contentError;
  }

  if (!content) {
    return { error: POST_GONE } as const;
  }

  // An unrecognised status has no transitions, so it is refused too.
  if (!canTransition(content.status as ContentStatus, "queued")) {
    return { error: PUBLISH_NOW_REFUSALS[content.status] ?? "This post cannot be published now." } as const;
  }

  const { data: accountRow, error: accountError } = await supabase
    .from("accounts")
    .select("timezone")
    .eq("id", accountId)
    .maybeSingle<{ timezone: string | null }>();

  if (accountError) {
    throw accountError;
  }

  const timezone = accountRow?.timezone ?? DEFAULT_TIMEZONE;
  // The next whole minute, not the current one: the minute could tick over
  // between here and the "already passed" check in updatePlannerContentSchedule.
  // The sender posts at the planned minute, so this goes out within about one.
  //
  // GMT/BST: the schedule action reads this wall-clock time back with Luxon,
  // which resolves the repeated hour after the clocks go back using the offset
  // in force now, so both passes of 01:00 to 01:59 land on the right instant.
  // The one exception is 01:59 BST, whose next minute is 01:00 GMT: that reads
  // back an hour early and is refused as already passed; a second press works.
  const target = DateTime.now().setZone(timezone).plus({ minutes: 1 }).startOf("minute");
  const date = target.toISODate();
  if (!date) {
    throw new Error(`Unable to work out the current time in ${timezone}.`);
  }

  return updatePlannerContentSchedule({ contentId, date, time: target.toFormat("HH:mm"), confirmResend });
}

/**
 * Check whether the saved copy still tells the truth at a proposed publish time.
 *
 * The content item is already confirmed to belong to the active brand by the
 * caller, so the variant is safe to look up by content_item_id. A read failure
 * is reported as "not evaluated" rather than as "no drift": we say nothing
 * rather than implying the copy was checked and passed.
 */
async function evaluateScheduleDrift({
  supabase,
  contentId,
  promptContext,
  publishAt,
}: {
  supabase: Awaited<ReturnType<typeof requireAuthContext>>["supabase"];
  contentId: string;
  promptContext: Record<string, unknown> | null;
  publishAt: DateTime;
}): Promise<TemporalDriftResult> {
  try {
    const { data, error } = await supabase
      .from("content_variants")
      .select("body")
      .eq("content_item_id", contentId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ body: string | null }>();

    if (error || !data?.body) {
      return { stale: false, evaluated: false, untrue: [], message: null };
    }

    return evaluateTemporalDrift({ body: data.body, promptContext, publishAt });
  } catch {
    return { stale: false, evaluated: false, untrue: [], message: null };
  }
}

export async function createPlannerContent(payload: unknown) {
  const { platform, placement } = createSchema.parse(payload);
  const { supabase, accountId, features } = await requireEntitledContext('create');

  // LinkedIn and Pinterest need the brand's switch, and have no stories.
  if (isBlockedPlatform(platform, features) || (isSendPlatform(platform) && placement === "story")) {
    throw new Error("This platform is not available for this brand.");
  }

  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from("content_items")
    .insert({
      account_id: accountId,
      platform,
      placement,
      status: "draft",
      updated_at: nowIso,
    })
    .select("id")
    .single();

  if (error) {
    throw error;
  }

  revalidatePath("/planner");

  return {
    ok: true as const,
    contentId: data.id,
  };
}

const HEX_COLOUR = /^#[0-9A-Fa-f]{6}$/;
const BANNER_POSITION_ENUM = z.enum(["top", "bottom", "left", "right"]);

const updateBannerSchema = z.object({
  contentItemId: z.string().uuid(),
  // The user's explicit on/off choice. `null` means "decide from the text",
  // which keeps older clients working: they only ever sent text.
  enabled: z.boolean().nullable(),
  position: BANNER_POSITION_ENUM.nullable(),
  bgColour: z.string().regex(HEX_COLOUR).nullable(),
  textColour: z.string().regex(HEX_COLOUR).nullable(),
  // Upper-bounded generously; the shared validator normalises/caps to 20.
  textOverride: z.string().max(200).nullable(),
});

export type UpdatePlannerBannerConfigInput = z.input<typeof updateBannerSchema>;

export async function updatePlannerBannerConfig(
  input: unknown,
): Promise<{ success?: boolean; error?: string }> {
  const data = updateBannerSchema.parse(input);
  const { supabase, accountId } = await requireEntitledContext('create');

  // Ownership check: confirm content item belongs to this account and is editable.
  const { data: content, error: fetchError } = await supabase
    .from("content_items")
    .select("id, account_id, status, platform, deleted_at")
    .eq("id", data.contentItemId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (fetchError) {
    logger.error("banner settings: post lookup failed", toLoggableError(fetchError), { accountId, contentId: data.contentItemId });
    return { error: BANNER_SAVE_FAILED };
  }

  if (!content) {
    return { error: "We could not find this post. Refresh the page and try again." };
  }

  const guard = { supabase, accountId, contentId: data.contentItemId, content };
  try {
    const refusal = await editRefusal(guard);
    if (refusal) {
      return { error: refusal };
    }
  } catch (guardError) {
    logger.error("banner settings: post state lookup failed", toLoggableError(guardError), { accountId, contentId: data.contentItemId });
    return { error: BANNER_SAVE_FAILED };
  }

  // Validate the text against the shared charset rules before anything else.
  const overlay = validateBannerText(data.textOverride);
  if (!overlay.ok) {
    return { error: overlay.reason };
  }

  // Enabled-but-blank is a real, wanted state: it means "print the computed
  // proximity label" (TONIGHT, THIS FRIDAY, FRIDAY 17TH JULY), which is what
  // event posts get automatically at creation. Deriving the flag from the text
  // alone made that unreachable from the planner, so a post that lost its
  // automatic strip could only get one back by typing words over it.
  //
  // An explicit `null` still falls back to the old text-derived behaviour so an
  // older client, which never sent a choice, keeps working unchanged.
  const bannerEnabled = data.enabled ?? overlay.value !== null;
  // Text is only meaningful while the strip is on. Clearing it here rather than
  // relying on the caller means the flag and the text can never disagree, so
  // turning a post back on later cannot resurrect wording the user removed.
  const bannerText = bannerEnabled ? overlay.value : null;

  try {
    if (!(await claimForEdit(supabase, accountId, data.contentItemId))) {
      return { error: EDIT_REFUSALS.changed };
    }
  } catch (claimError) {
    logger.error("banner settings: post update failed", toLoggableError(claimError), { accountId, contentId: data.contentItemId });
    return { error: BANNER_SAVE_FAILED };
  }

  const { error } = await supabase
    .from("content_variants")
    .update({
      banner_enabled: bannerEnabled,
      banner_position: data.position,
      banner_bg: data.bgColour,
      banner_text_colour: data.textColour,
      banner_text_override: bannerText,
    })
    .eq("content_item_id", data.contentItemId);

  if (error) {
    logger.error("banner settings: save failed", toLoggableError(error), { accountId, contentId: data.contentItemId });
    return { error: BANNER_SAVE_FAILED };
  }

  try {
    if (await sendStartedSince(guard)) {
      return { error: EDIT_REFUSALS.startedWhileSaving };
    }
  } catch (checkError) {
    logger.error("banner settings: post state lookup failed", toLoggableError(checkError), { accountId, contentId: data.contentItemId });
    return { error: BANNER_SAVE_FAILED };
  }

  revalidatePath("/planner");
  revalidatePath(`/planner/${data.contentItemId}`);

  return { success: true };
}
