"use client";

import type { Platform } from "@/types/content";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { DateTime } from "luxon";
import { Play, RefreshCw, Trash2 } from "lucide-react";

import {
  deletePlannerContent,
  publishPlannerContentNow,
  restorePlannerContent,
  retryPlannerSend,
} from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button, type ButtonProps } from "@/components/ui/button";
import { resendQuestion } from "@/features/planner/resend-question";

/**
 * The live publish worker takes anything due within its five minute lead
 * window on its next run (the scheduler cron runs every minute). A send time
 * later than this means the slot was taken and the post was moved, so it is
 * not going out "now".
 */
const SEND_NOW_WINDOW_MINUTES = 5;

// The page is a server component and cannot pass an icon component across the
// client boundary, so it picks one by name.
const PUBLISH_ICONS = { play: Play, retry: RefreshCw } as const;

interface PublishNowButtonProps {
  contentId: string;
  label?: string;
  variant?: ButtonProps["variant"];
  icon?: keyof typeof PUBLISH_ICONS;
  /** Asked before sending, for a post that may already be out. */
  confirmMessage?: string;
  /** The confirm message asks about sending a second time, so a yes to it covers that. */
  confirmResend?: boolean;
  platformName?: string;
  /** Called once the request has been answered, sent or refused. */
  onSettled?: () => void;
}

export function PublishNowButton({
  contentId,
  label = "Publish now",
  variant = "amber",
  icon = "play",
  confirmMessage,
  confirmResend = false,
  platformName = "the platform",
  onSettled,
}: PublishNowButtonProps): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const handleClick = async () => {
    if (confirmMessage && !(await confirm({ title: "Send it now?", description: confirmMessage, confirmLabel: "Send it now" }))) return;
    send(confirmResend);
  };

  const send = (resend: boolean) => {
    startTransition(async () => {
      try {
        const result = await publishPlannerContentNow({ contentId, ...(resend ? { confirmResend: true } : {}) });

        if ("needsResendConfirm" in result && result.needsResendConfirm) {
          void confirm(resendQuestion(platformName, "Send it now")).then((yes) => {
            if (yes) send(true);
          });
          return;
        }

        if ("error" in result && typeof result.error === "string") {
          toast.error("Could not publish", { description: result.error });
          onSettled?.();
          router.refresh();
          return;
        }

        if (!("ok" in result)) return;

        const sendAt = DateTime.fromISO(result.scheduledFor, { zone: "utc" }).setZone(result.timezone);
        const minutesAway = sendAt.diffNow("minutes").minutes;

        if (minutesAway > SEND_NOW_WINDOW_MINUTES) {
          // Another feed post on this channel already has this minute, so the
          // schedule action moved this one to the next free half-hour slot.
          const slotNote = "Another post already goes out on this channel at this time, so this one takes the next free slot.";
          toast.info(`Scheduled for ${sendAt.toFormat("HH:mm")}`, {
            description: result.warning ? `${slotNote} ${result.warning}` : slotNote,
            durationMs: 9000,
          });
        } else if (result.warning) {
          // Advisory only: the post is already on its way.
          toast.info("Publishing now, but check the copy", { description: result.warning, durationMs: 9000 });
        } else {
          toast.success("Publishing now", { description: "It should go out within a couple of minutes." });
        }

        onSettled?.();
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error("Could not publish", { description: message });
        router.refresh();
      }
    });
  };

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size="md"
        className="max-md:min-h-11"
        icon={PUBLISH_ICONS[icon]}
        onClick={handleClick}
        disabled={isPending}
      >
        {isPending ? "Publishing…" : label}
      </Button>
      {confirmDialog}
    </>
  );
}

interface CancelPostButtonProps {
  contentId: string;
}

export function CancelPostButton({ contentId }: CancelPostButtonProps): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  // Runs from the toast after this page has gone, so it must not rely on
  // component state.
  const handleUndo = async () => {
    try {
      const restored = await restorePlannerContent({ contentId });
      if (restored && "error" in restored && restored.error) {
        toast.error("Could not restore post", { description: restored.error });
        router.refresh();
        return;
      }
      toast.success("Post restored", { description: restored?.notice ?? "The post is back in your planner." });
    } catch {
      // A thrown server action reaches the browser as technical text: never show it.
      const message = "Please try again.";
      toast.error("Could not restore post", { description: message });
      router.refresh();
    }
  };

  const handleClick = async () => {
    const confirmed = await confirm({
      title: "Cancel this post?",
      description: "It will not be published. It moves to Trash, where you can restore it.",
      confirmLabel: "Cancel this post",
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await deletePlannerContent({ contentId, onlyIfUnpublished: true });
        if (result && "error" in result && typeof result.error === "string") {
          toast.error("Could not cancel post", { description: result.error });
          router.refresh();
          return;
        }
        toast.success("Post cancelled", {
          description: "It will not be published. Undo within 10 seconds, or restore it later from Trash in the planner.",
          durationMs: 10_000,
          action: { label: "Undo", onClick: handleUndo },
        });
        // The post page only shows live posts, so go back to the planner.
        router.push("/planner");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error("Could not cancel post", { description: message });
        router.refresh();
      }
    });
  };

  return (
    <>
      <Button type="button" variant="danger" size="md" className="max-md:min-h-11" icon={Trash2} onClick={handleClick} disabled={isPending}>
        {isPending ? "Cancelling…" : "Cancel this post"}
      </Button>
      {confirmDialog}
    </>
  );
}

/**
 * Retry for a post the app sends itself (LinkedIn or Pinterest). An unconfirmed send may
 * already be on the page, so it asks first.
 */
export function RetrySendButton({
  contentId,
  unconfirmed,
  platform,
  unsavedWarning,
  onSettled,
}: {
  contentId: string;
  unconfirmed: boolean;
  platform?: Platform | null;
  unsavedWarning?: string;
  onSettled?: () => void;
}): React.JSX.Element {
  const where = platform === "pinterest" ? "Pinterest board" : "LinkedIn page";
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const handleClick = async () => {
    const resend = unconfirmed
      ? `Check the ${where} first. If the post is already there, sending it again will post it twice.`
      : undefined;
    const description = [unsavedWarning, resend].filter(Boolean).join(" ");
    if (description && !(await confirm({ title: "Send it again?", description, confirmLabel: "Send it again" }))) {
      return;
    }
    startTransition(async () => {
      try {
        const result = await retryPlannerSend({ contentId });
        if (result.error) {
          toast.error("Could not retry", { description: result.error });
          onSettled?.();
          router.refresh();
          return;
        }
        toast.success("Queued again", { description: "It should go out within a couple of minutes." });
        onSettled?.();
      } catch {
        toast.error("Could not retry", { description: "Please try again." });
        router.refresh();
      }
    });
  };

  return (
    <>
      <Button type="button" variant="secondary" size="md" className="max-md:min-h-11" icon={RefreshCw} onClick={handleClick} disabled={isPending}>
        {isPending ? "Queueing..." : "Retry"}
      </Button>
      {confirmDialog}
    </>
  );
}
