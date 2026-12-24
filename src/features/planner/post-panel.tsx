"use client";

/**
 * One post, shown the same way in the calendar drawer and on the post page:
 * one preview, one media editor, one time editor and the same actions.
 *
 * The caption being typed lives here. It is only replaced by the saved one
 * when nothing has been typed, so saving the time or the picture, or a
 * refresh, never wipes it.
 */

import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { AlertTriangle, Link2, Pencil } from "lucide-react";

import { updatePlannerContentBody } from "@/app/(app)/planner/actions";
import { MediaFrame, MediaFrameVideo, resolveMediaPlacement } from "@/components/media/media-frame";
import { useAuth } from "@/components/providers/auth-provider";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { ApproveDraftButton } from "@/features/planner/approve-draft-button";
import { BannerControls } from "@/features/planner/banner-controls";
import { BannerOverlay } from "@/features/planner/banner-overlay";
import { PlannerMediaSwapButton } from "@/features/planner/planner-media-swap-button";
import { CancelPostButton, PublishNowButton, RetrySendButton } from "@/features/planner/planner-post-actions";
import { PostSchedule } from "@/features/planner/post-schedule";
import { useUnsavedGuard } from "@/features/planner/use-unsaved-guard";
import { formatPlatformLabel } from "@/features/planner/utils";
import type { ResolvedConfig } from "@/lib/banner/config";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { useNowMinute } from "@/lib/hooks/use-now-minute";
import type { PlannerContentDetail } from "@/lib/planner/data";
import { isMetaPlatform } from "@/lib/platforms/registry";
import { needsReconnecting, publishFailureText } from "@/lib/publishing/failure-messages";
import { canTransition } from "@/lib/publishing/state-machine";
import { extractCampaignTiming } from "@/lib/scheduling/campaign-timing";
import { getProximityLabel } from "@/lib/scheduling/proximity-label";
import { formatUkShortDateTime } from "@/lib/utils/date";

import { UNCONFIRMED_LEFT_MESSAGE } from "../../../supabase/functions/_shared/publish-unconfirmed";
import { TOO_LATE_MESSAGE } from "../../../supabase/functions/publish-queue/limits";

const EDITABLE_STATUSES = new Set<PlannerContentDetail["status"]>(["draft", "scheduled", "queued", "failed"]);

const UNSAVED_PUBLISH_WARNING =
  "Your changes to the caption are not saved. Posting now sends the saved caption, without them.";

export interface PostPanelProps {
  detail: PlannerContentDetail;
  variant: "drawer" | "page";
  brandName?: string | null;
  timezone?: string;
  /** Re-reads a drawer's own copy of the post. The page needs nothing: a save redraws it. */
  onChanged?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** More actions, shown under the drawer's own. */
  children?: ReactNode;
}

export function PostPanel({ detail, variant, brandName, timezone, onChanged, onDirtyChange, children }: PostPanelProps): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const authZone = useAuth()?.timezone;
  const zone = timezone ?? authZone ?? DEFAULT_TIMEZONE;
  const changed = () => onChanged?.();
  /** After a refusal nothing redraws by itself, so the screen is asked for again. */
  const refused = () => {
    onChanged?.();
    router.refresh();
  };
  const { confirm, confirmDialog } = useConfirm();

  const inDrawer = variant === "drawer";
  const isStory = detail.placement === "story";
  const isEditable = EDITABLE_STATUSES.has(detail.status);
  const canEditCopy = isEditable && !isStory;
  const platformName = detail.platform ? formatPlatformLabel(detail.platform) : "the platform";
  const channel = detail.platform ? `on ${platformName}` : "";
  const name = brandName?.trim() || "Your brand";

  // --- Caption ---------------------------------------------------------
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
  const [saved, setSaved] = useState<{ from: string; to: string } | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  /** The newer caption a save was refused for, until the owner chooses. */
  const [theirs, setTheirs] = useState<string | null>(null);
  const [isApproving, setIsApproving] = useState(false);
  const [isSaving, startSaving] = useTransition();
  const body = saved && saved.from === detail.body ? saved.to : detail.body;
  const untouched = !draft || draft.text === draft.base;
  const text = untouched ? body : draft.text;
  const isDirty = !untouched && draft.text.trim() !== body.trim();

  useUnsavedGuard(isDirty, confirm);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  /** Saves the typed caption. Returns why it could not, if it could not. */
  const persistCaption = async (): Promise<string | null> => {
    const trimmed = text.trim();
    if (!trimmed) return "Write something before saving.";
    const result = await updatePlannerContentBody({ contentId: detail.id, body: trimmed, baseBody: draft?.base ?? body });
    if ("error" in result && result.error) {
      if ("currentBody" in result && typeof result.currentBody === "string") setTheirs(result.currentBody);
      return result.error;
    }
    setSaved({ from: detail.body, to: trimmed });
    setDraft(null);
    return null;
  };

  const handleSaveCaption = () => {
    setCopyError(null);
    startSaving(async () => {
      try {
        const problem = await persistCaption();
        if (problem) {
          setCopyError(problem);
          toast.error("Save failed", { description: problem });
          refused();
        } else {
          toast.success("Copy updated", {
            description:
              detail.status === "draft"
                ? "Approve the draft to schedule it with this wording."
                : detail.status === "scheduled" && detail.scheduledFor
                  ? `It goes out with this wording ${channel} on ${DateTime.fromISO(detail.scheduledFor, { zone: "utc" }).setZone(zone).toFormat("cccc d LLLL 'at' HH:mm")}.`
                  : "It will be sent with this wording.",
          });
          changed();
        }
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "We could not save the post copy. Please try again.";
        setCopyError(message);
        toast.error("Save failed", { description: message });
        refused();
      }
    });
  };

  // --- Strip on the picture -------------------------------------------
  const nowMinute = useNowMinute();
  const [bannerOverride, setBannerOverride] = useState<ResolvedConfig | null>(null);
  // What was just set here gives way to the next read of the post.
  const overridesKey = JSON.stringify(detail.bannerOverrides);
  const [readOverridesKey, setReadOverridesKey] = useState(overridesKey);
  if (readOverridesKey !== overridesKey) {
    setReadOverridesKey(overridesKey);
    setBannerOverride(null);
  }
  const bannerConfig = bannerOverride ?? detail.bannerConfig;
  const bannerLabel = useMemo(() => {
    if (!bannerConfig.enabled) return null;
    if (!detail.campaign?.campaignType || !detail.campaign?.metadata) return detail.bannerLabel;
    try {
      const timing = extractCampaignTiming({
        campaign_type: detail.campaign.campaignType,
        metadata: detail.campaign.metadata,
      });
      // The sender words the strip in London time.
      const referenceAt = detail.scheduledFor
        ? DateTime.fromISO(detail.scheduledFor, { zone: DEFAULT_TIMEZONE })
        : DateTime.fromJSDate(nowMinute).setZone(DEFAULT_TIMEZONE);
      return getProximityLabel({ referenceAt, campaignTiming: timing });
    } catch {
      return detail.bannerLabel;
    }
  }, [bannerConfig.enabled, detail.bannerLabel, detail.campaign, detail.scheduledFor, nowMinute]);

  // --- What may be done ------------------------------------------------
  const sendState = detail.sendState ?? null;
  // A stored error is not a failure by itself: a post waiting to be retried carries one too.
  const isFailed = detail.status === "failed" || sendState === "failed" || sendState === "uncertain";
  // Only a post the state machine lets move to queued can be sent now, and an
  // unconfirmed send is only ever repeated by a button that warns first.
  const canPublishNow = canTransition(detail.status, "queued") && sendState !== "uncertain" && sendState !== "sent";
  const unsavedWarning = isDirty ? UNSAVED_PUBLISH_WARNING : undefined;
  const leftUnconfirmed = detail.leftUnconfirmed ?? detail.lastError === UNCONFIRMED_LEFT_MESSAGE;
  const failureText = publishFailureText({ error: detail.lastError, platform: detail.platform, placement: detail.placement });
  const offerReconnect = needsReconnecting({ error: detail.lastError, platform: detail.platform, placement: detail.placement });
  const resendWarning = leftUnconfirmed
    ? `Check ${platformName} first. If the post is already there, sending it again will post it twice. Send it now?`
    : undefined;

  const mediaPlacement = resolveMediaPlacement({ placement: detail.placement });
  const unshown = detail.unshownMedia ?? [];
  const lost = detail.lostMediaCount ?? 0;
  const picturesUnread =
    detail.mediaUnread ?? (detail.mediaIds.length > 0 && detail.media.length === 0 && !unshown.length && !lost);
  // What the editor starts with is what saving keeps, so it includes the pictures with no preview.
  const known = new Map([...detail.media, ...unshown].map((media) => [media.id, media]));
  const attached = detail.mediaIds.length ? detail.mediaIds.flatMap((id) => known.get(id) ?? []) : detail.media;

  const recovery = isFailed ? (
    <section className="space-y-3 rounded-[var(--r-xl)] border border-[var(--c-line-2)] bg-[var(--c-card-raised)] p-4 sm:p-6">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-[var(--c-claret)]" aria-hidden />
        <div className="min-w-0 space-y-1">
          <h2 className="text-[15px] font-semibold">
            {sendState === "uncertain"
              ? `Check ${platformName} before retrying.`
              : leftUnconfirmed
                ? "We could not confirm this post went out."
                : detail.lastError === TOO_LATE_MESSAGE
                  ? "This post was not sent."
                  : `${detail.platform ? platformName : "The platform"} couldn't accept this post.`}
          </h2>
          <p className="text-[15px] text-[var(--c-ink-2)]">
            {failureText ?? "Something went wrong when we tried to post. Try posting again."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {offerReconnect && (
          <Button variant="primary" size="md" className="max-md:min-h-11" asChild>
            <Link href="/connections">
              <Link2 className="size-4 shrink-0" />
              Reconnect {platformName}
            </Link>
          </Button>
        )}
        {(sendState === "failed" || sendState === "uncertain") && (
          <RetrySendButton
            contentId={detail.id}
            unconfirmed={sendState === "uncertain"}
            platform={detail.platform}
            unsavedWarning={unsavedWarning}
            onSettled={changed}
          />
        )}
        {canPublishNow && !sendState && (
          <PublishNowButton
            contentId={detail.id}
            label={leftUnconfirmed ? "Send it again" : "Try again now"}
            confirmMessage={[unsavedWarning, resendWarning].filter(Boolean).join(" ") || undefined}
            confirmResend={leftUnconfirmed}
            platformName={platformName}
            variant="secondary"
            icon="retry"
            onSettled={changed}
          />
        )}
      </div>
      {detail.lastAttemptedAt && (
        <p className="text-xs text-[var(--c-ink-3)]">Last tried {formatUkShortDateTime(detail.lastAttemptedAt)}</p>
      )}
    </section>
  ) : null;

  // The post page has its own notices for these, with the buttons that answer them.
  const holdNotice =
    inDrawer && !isFailed && (detail.holdState || sendState === "held") ? (
      <div role="status" className="space-y-1 rounded-lg border border-[var(--c-orange)] p-3 text-sm">
        <p className="font-medium">
          {detail.holdState === "unconfirmed"
            ? "We could not confirm this post went out. Open the full page to answer."
            : "This post is on hold."}
        </p>
        {failureText ? <p className="text-[var(--c-ink-2)]">{failureText}</p> : null}
      </div>
    ) : null;

  const schedule = (
    <PostSchedule
      contentId={detail.id}
      scheduledFor={detail.scheduledFor}
      canEdit={isEditable}
      timezone={zone}
      channel={channel}
      platformName={platformName}
      onSaved={changed}
      onRefused={refused}
    />
  );

  const preview = (
    <article className="min-w-0 overflow-hidden rounded-[var(--r-xl)] border border-[var(--c-line)] bg-[var(--c-card-raised)]">
      <header className="flex items-center gap-3 border-b border-[var(--c-line)] p-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--c-orange)] text-sm font-semibold text-white"
          aria-hidden
        >
          {name.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 truncate text-sm font-semibold">{name}</span>
      </header>

      <div className="space-y-2 p-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="eyebrow text-[var(--c-ink-3)]">Media ({detail.media.length})</h3>
          {isEditable ? (
            <PlannerMediaSwapButton
              contentId={detail.id}
              initialMedia={attached.map((media) => ({ id: media.id, mediaType: media.mediaType, fileName: media.fileName }))}
              placement={detail.placement}
              platform={detail.platform}
              buttonLabel={attached.length > 0 ? "Edit media" : "Add media"}
              ariaLabel={attached.length > 0 ? "Edit media" : "Add media"}
              buttonVariant="ghost"
              buttonSize="sm"
              className="max-md:min-h-11"
              disabled={picturesUnread}
              title={detail.campaign?.name ?? "Planned post"}
              onUpdated={() => changed()}
              onRefused={refused}
            />
          ) : null}
        </div>
        {!picturesUnread && unshown.length > 0 && (
          <p role="status" className="text-sm text-[var(--c-ink-2)]">
            {unshown.length === 1
              ? "One picture could not be shown here. Saving keeps it on the post."
              : `${unshown.length} pictures could not be shown here. Saving keeps them on the post.`}
          </p>
        )}
        {!picturesUnread && lost > 0 && (
          <p role="alert" className="text-sm text-[var(--c-claret)]">
            {lost === 1
              ? "A picture on this post is no longer in your library. Choose another one."
              : `${lost} pictures on this post are no longer in your library. Choose others.`}
          </p>
        )}
        {picturesUnread ? (
          <p role="alert" className="text-sm text-[var(--c-claret)]">
            The pictures on this post could not be loaded. Reload the page to try again.
          </p>
        ) : attached.length === 0 && !lost ? (
          <p className="text-sm italic text-[var(--c-ink-3)]">No media attached.</p>
        ) : (
          detail.media.map((media) =>
            media.mediaType === "image" ? (
              <MediaFrame key={media.id} placement={mediaPlacement} size="full">
                <BannerOverlay
                  mediaUrl={media.url}
                  config={bannerConfig}
                  label={bannerLabel}
                  storyPrompt={detail.storyPrompt}
                  className="h-full w-full"
                />
              </MediaFrame>
            ) : (
              <MediaFrameVideo key={media.id} src={media.url} placement={detail.placement} size="full" controls />
            ),
          )
        )}
      </div>

      <div className="space-y-2 border-t border-[var(--c-line)] p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="eyebrow text-[var(--c-ink-3)]">Copy</h3>
          {canEditCopy && !draft && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-md:min-h-11"
              icon={Pencil}
              aria-label="Edit caption"
              disabled={isApproving}
              onClick={() => setDraft({ base: body, text: body })}
            >
              Edit
            </Button>
          )}
        </div>
        {isStory ? (
          <p className="text-sm italic text-[var(--c-ink-3)]">Stories are posted without captions.</p>
        ) : draft ? (
          <div className="space-y-2">
            <textarea
              aria-label="Caption"
              value={text}
              onChange={(event) => {
                if (isApproving) return;
                setDraft({ base: untouched ? body : draft.base, text: event.target.value });
                setCopyError(null);
              }}
              rows={8}
              readOnly={!canEditCopy || isSaving || isApproving}
              className="w-full resize-y rounded-md border border-[var(--c-line-2)] bg-[var(--c-card)] px-3 py-2 text-base leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--c-orange)] md:text-sm"
            />
            {!canEditCopy && (
              <p role="alert" className="text-sm text-[var(--c-claret)]">
                This post can no longer be edited. Copy your changes if you need them.
              </p>
            )}
            {copyError && <p role="alert" className="text-sm text-[var(--c-claret)]">{copyError}</p>}
            {theirs !== null && (
              <div className="space-y-2 rounded-md border border-[var(--c-orange)] p-3">
                <p className="text-xs font-medium">The newer text</p>
                <p className="whitespace-pre-wrap break-words text-sm">{theirs}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="max-md:min-h-11"
                    onClick={() => {
                      setSaved({ from: detail.body, to: theirs });
                      setDraft(null);
                      setTheirs(null);
                      setCopyError(null);
                      refused();
                    }}
                  >
                    Use the newer text
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="max-md:min-h-11"
                    onClick={() => {
                      setDraft({ base: theirs, text });
                      setTheirs(null);
                      setCopyError(null);
                    }}
                  >
                    Keep my text
                  </Button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[var(--c-ink-3)]">{text.length.toLocaleString("en-GB")} characters</span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-md:min-h-11"
                  onClick={() => {
                    setDraft(null);
                    setCopyError(null);
                    setTheirs(null);
                  }}
                  disabled={isSaving || isApproving}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="max-md:min-h-11"
                  onClick={handleSaveCaption}
                  disabled={!canEditCopy || !isDirty || isSaving || isApproving}
                >
                  {isSaving ? "Saving…" : "Save caption"}
                </Button>
              </div>
            </div>
          </div>
        ) : body ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{body}</p>
        ) : (
          <p className="text-sm italic text-[var(--c-ink-3)]">No copy yet.</p>
        )}
      </div>
    </article>
  );

  // LinkedIn and Pinterest are sent the image as it is, so there is no strip to set.
  const stripControls = isMetaPlatform(detail.platform) ? (
    <BannerControls
      contentItemId={detail.id}
      status={detail.status}
      accountDefaults={detail.accountBannerDefaults}
      overrides={detail.bannerOverrides}
      autoLabel={bannerLabel}
      onUpdate={setBannerOverride}
      onChanged={changed}
      onRefused={refused}
    />
  ) : null;

  const approve =
    detail.status === "draft" ? (
      <ApproveDraftButton
        contentId={detail.id}
        channel={channel}
        onSettled={changed}
        onPendingChange={setIsApproving}
        platformName={platformName}
        // A caption that could not be saved must not be approved in its old form.
        onBeforeApprove={async () => {
          if (!isDirty || !canEditCopy) return;
          const problem = await persistCaption();
          return problem ? { error: problem } : undefined;
        }}
      />
    ) : null;

  const publishNow =
    isEditable && canPublishNow && !isFailed ? (
      <PublishNowButton contentId={detail.id} confirmMessage={unsavedWarning} platformName={platformName} onSettled={changed} />
    ) : null;

  if (inDrawer) {
    return (
      <div className="space-y-5">
        {holdNotice}
        {recovery}
        {schedule}
        {preview}
        {stripControls}
        <div className="flex flex-col gap-2 border-t border-[var(--c-line)] pt-4 [&>button]:w-full">
          {approve}
          {publishNow}
          {children}
        </div>
        {confirmDialog}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5">
      {recovery}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <div className="min-w-0 space-y-5">
          <div className="rounded-[var(--r-xl)] border border-[var(--c-line)] bg-[var(--c-card)] p-4">{schedule}</div>
          {stripControls}
        </div>
        {preview}
      </div>
      {approve ? <div className="flex justify-end">{approve}</div> : null}
      {/* Each part above saves its own edits, so there is no page-level save.
          Posts being sent or already posted cannot be cancelled, so they get no footer. */}
      {isEditable && (
        <footer className="flex flex-wrap items-center justify-between gap-2 pb-8">
          <CancelPostButton contentId={detail.id} />
          <div className="flex items-center gap-2">{publishNow}</div>
        </footer>
      )}
      {confirmDialog}
    </div>
  );
}
