"use client";

import { useEffect, useTransition, useState } from "react";
import { useRouter } from "next/navigation";

import { approveDraftContent } from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { resendQuestion } from "@/features/planner/resend-question";
import { formatUkDateTime } from "@/lib/utils/date";

interface ApproveDraftButtonProps {
  contentId: string;
  disableRefresh?: boolean;
  onApproved?: (result: { status: string; scheduledFor: string | null }) => void;
  /** Called before the approve action — use to auto-save unsaved edits. If it throws, approval is aborted. */
  onBeforeApprove?: () => Promise<{ error: string } | void>;
  /** "on Facebook", for the message that says what happens next. */
  channel?: string;
  /** Called once the request has been answered, approved or refused. */
  onSettled?: () => void;
  /** True from the press until the approval has been answered. */
  onPendingChange?: (pending: boolean) => void;
  /** Names the page to check, when the post may already be out. */
  platformName?: string;
}

export function ApproveDraftButton({ contentId, disableRefresh = false, onApproved, onBeforeApprove, channel, onSettled, onPendingChange, platformName = "the page" }: ApproveDraftButtonProps) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const toast = useToast();
  const { confirm, confirmDialog } = useConfirm();

  useEffect(() => {
    onPendingChange?.(isPending);
    // Approving takes the button away: whatever it locked is let go.
    return () => onPendingChange?.(false);
  }, [isPending, onPendingChange]);

  const handleClick = (confirmResend?: boolean) => {
    setError(null);
    const optimisticToastId = toast.info("Approving draft…", { durationMs: 1800 });
    startTransition(async () => {
      try {
        // A reason from saving the edits is shown just as one from approving is.
        const refused = onBeforeApprove ? await onBeforeApprove() : undefined;
        const result = refused ?? (await approveDraftContent({ contentId, ...(confirmResend ? { confirmResend } : {}) }));
        toast.dismiss(optimisticToastId);

        if ("needsResendConfirm" in result && result.needsResendConfirm) {
          void confirm(resendQuestion(platformName, "Send it again")).then((yes) => {
            if (yes) handleClick(true);
          });
          return;
        }

        if ("error" in result && result.error) {
          setError(result.error);
          toast.error("Approval failed", { description: result.error });
          onSettled?.();
          return;
        }

        if (!("status" in result)) return;
        const scheduledFor = result.scheduledFor ? new Date(result.scheduledFor) : null;

        if (result?.status === "scheduled") {
          toast.success("Draft approved", {
            description: scheduledFor
              ? `Scheduled for ${formatUkDateTime(scheduledFor)}${channel ? ` ${channel}` : ""}`
              : `Queued to publish ${channel ? `${channel} ` : ""}as soon as possible.`,
          });
        } else {
          toast.info("Draft already processed", {
            description: scheduledFor
              ? `Current status: ${result?.status} · ${formatUkDateTime(scheduledFor)}`
              : `Current status: ${result?.status ?? "unknown"}`,
          });
        }
        if (!disableRefresh) {
          router.refresh();
        }
        onApproved?.({ status: result?.status ?? "unknown", scheduledFor: scheduledFor?.toISOString() ?? null });
        onSettled?.();
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "We could not approve this draft. Please try again.";
        setError(message);
        toast.dismiss(optimisticToastId);
        toast.error("Approval failed", {
          description: message,
        });
      }
    });
  };

  return (
    <div className="flex w-full flex-col items-end gap-1 sm:w-auto">
      <Button
        type="button"
        onClick={() => handleClick()}
        disabled={isPending}
        size="sm"
        className="w-full text-xs max-md:min-h-11 sm:w-auto"
      >
        {isPending ? "Approving…" : "Review & approve"}
      </Button>
      <div aria-live="polite" className="min-h-[1rem] text-xs text-rose-600">
        {error ?? ""}
      </div>
      {confirmDialog}
    </div>
  );
}
