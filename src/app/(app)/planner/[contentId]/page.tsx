import { formatUkLongDateTime } from '@/lib/utils/date';
import type { Metadata } from 'next';
import Link from "next/link";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { ArrowLeft } from "lucide-react";

import { BelongsToCard } from "@/features/planner/belongs-to-card";
import { GoogleVersionSection } from "@/features/planner/google-version-section";
import { PostPanel } from "@/features/planner/post-panel";
import { SendStatusNotice } from "@/features/planner/send-status-notice";
import { UnconfirmedSendSection } from "@/features/planner/unconfirmed-send-section";
import { formatPlatformLabel } from "@/features/planner/utils";
import { getPlannerContentDetail } from "@/lib/planner/data";
import { getCurrentUser } from "@/lib/auth/server";
import { getGooglePostSection } from "@/lib/google-posts/post-section";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { toDisplayStatus } from "@/lib/planner/status";
import { Status } from "@/components/ui/status";
import type { ContentType } from "@/types/content";
import { PlatformDot } from "@/components/ui/platform-dot";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: 'Post | Cheers' };

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function relativeCountdown(dt: DateTime): string {
  const diff = dt.diffNow(["days", "hours", "minutes"]);
  if (diff.days >= 1) return `${Math.floor(diff.days)}d ${Math.floor(diff.hours)}h`;
  if (diff.hours >= 1) return `${Math.floor(diff.hours)}h ${Math.floor(diff.minutes)}m`;
  if (diff.minutes >= 1) return `${Math.floor(diff.minutes)}m`;
  return "imminently";
}

const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  instant_post: "Instant post",
  story: "Story",
  event: "Event post",
  promotion: "Promotion",
  weekly_recurring: "Weekly post",
};

/* ------------------------------------------------------------------ */
/*  Page                                                               */
/* ------------------------------------------------------------------ */

export default async function PlannerContentPage({
  params,
}: { params: Promise<{ contentId: string }> }) {
  const { contentId } = await params;
  // The media library is not read here: the editor asks for it when it is opened.
  const [detail, user] = await Promise.all([getPlannerContentDetail(contentId), getCurrentUser()]);

  if (!detail) {
    notFound();
  }

  const timezone = user?.timezone ?? DEFAULT_TIMEZONE;
  const isFailed =
    detail.status === "failed" || detail.sendState === "failed" || detail.sendState === "uncertain";
  const isWaiting = !isFailed && (detail.status === "scheduled" || detail.status === "queued");

  const [googleSection, unconfirmed, sendNotice] = await Promise.all([
    // Hidden (and nothing Google read) unless the brand's Google switch is on and
    // this is a Facebook feed post.
    getGooglePostSection({
      id: detail.id,
      platform: detail.platform,
      placement: detail.placement,
      body: detail.body,
    }),
    UnconfirmedSendSection({ contentId: detail.id, platform: detail.platform, status: detail.status }),
    isWaiting
      ? SendStatusNotice({
          contentId: detail.id,
          platform: detail.platform ?? "facebook",
          placement: detail.placement ?? "feed",
          lastError: detail.lastError ?? null,
        })
      : null,
  ]);

  const scheduledLocal = detail.scheduledFor
    ? DateTime.fromISO(detail.scheduledFor, { zone: "utc" }).setZone(timezone)
    : null;
  // Only a scheduled post is going to go out by itself.
  const countdown =
    detail.status === "scheduled" && !detail.holdState && scheduledLocal && scheduledLocal > DateTime.now()
      ? relativeCountdown(scheduledLocal)
      : null;
  // Placement first: a story made without a content type is stored as an instant post.
  const typeLabel =
    detail.placement === "story" ? "Story" : detail.contentType ? CONTENT_TYPE_LABELS[detail.contentType] : "Post";
  const heading = detail.campaign?.name ?? typeLabel;

  return (
    <div className="flex h-full min-w-0 flex-col gap-6 font-sans" style={{ color: "var(--c-ink)" }}>
      {/* ---- Breadcrumb ---- */}
      <nav className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="max-md:min-h-11" asChild>
          <Link href="/planner" className="inline-flex items-center gap-1.5">
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to planner
          </Link>
        </Button>
        <span style={{ color: "var(--c-ink-4)" }}>/</span>
        <span className="text-[13px]" style={{ color: "var(--c-ink-3)" }}>
          {scheduledLocal ? formatUkLongDateTime(scheduledLocal) : "Unscheduled"}
        </span>
      </nav>

      {/* ---- Header area ---- */}
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <PlatformDot platform={detail.platform} size={28} />
          <span className="eyebrow" style={{ color: "var(--c-ink-3)" }}>
            {formatPlatformLabel(detail.platform)} · {detail.placement === "story" ? "Story" : "Feed post"}
          </span>
          <Status status={toDisplayStatus(detail.status, detail.holdState)} size="sm" />
        </div>
        <h1 className="break-words text-[19px] font-semibold leading-snug">{heading}</h1>
        <p className="text-[13px]" style={{ color: "var(--c-ink-3)" }}>
          {typeLabel}
          {countdown && (
            <>
              {" · Will go out in "}
              <span className="mono">{countdown}</span>
            </>
          )}
        </p>
      </header>

      {unconfirmed}
      {sendNotice}

      <PostPanel
        key={detail.id}
        detail={detail}
        variant="page"
        brandName={user?.businessName}
        timezone={timezone}
      />

      <div className="mx-auto w-full max-w-[1200px]">
        <BelongsToCard campaignName={detail.campaign?.name} />
      </div>

      {/* ---- Google version (decision D12) ---- */}
      {googleSection.kind !== "hidden" && (
        <GoogleVersionSection section={googleSection} timezone={timezone} />
      )}
    </div>
  );
}
