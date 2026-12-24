"use client";

import { useState, useTransition } from "react";
import { DateTime } from "luxon";
import { Calendar, Check, Clock, Pencil, X } from "lucide-react";

import { updatePlannerContentSchedule } from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { resendQuestion } from "@/features/planner/resend-question";

interface PostScheduleProps {
  contentId: string;
  scheduledFor: string | null;
  canEdit: boolean;
  timezone: string;
  /** "on Facebook", for the message that says what happens next. */
  channel: string;
  onSaved: () => void;
  /** The new time was refused: the post may not be what is on screen. */
  onRefused?: () => void;
  platformName?: string;
}

const INPUT_CLASS =
  "min-h-11 min-w-0 rounded-md border border-[var(--c-line-2)] bg-[var(--c-card-raised)] px-2 text-base md:text-sm";

/** When the post goes out, in the brand's zone, with its one editor. */
export function PostSchedule({ contentId, scheduledFor, canEdit, timezone, channel, onSaved, onRefused, platformName = "the platform" }: PostScheduleProps): React.JSX.Element {
  const toast = useToast();
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // What was saved here, until the post has been read again.
  const [saved, setSaved] = useState<{ from: string | null; to: string } | null>(null);

  const current = saved && saved.from === scheduledFor ? saved.to : scheduledFor;
  const currentDt = current ? DateTime.fromISO(current, { zone: "utc" }).setZone(timezone) : null;
  const minDate = DateTime.now().setZone(timezone).toISODate() ?? "";

  const open = () => {
    const start = currentDt ?? DateTime.now().setZone(timezone).plus({ minutes: 15 });
    setDate(start.toISODate() ?? "");
    setTime(start.toFormat("HH:mm"));
    setError(null);
    setEditing(true);
  };

  const save = (confirmResend?: boolean) => {
    if (!date || !time) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await updatePlannerContentSchedule({ contentId, date, time, ...(confirmResend ? { confirmResend } : {}) });
        if ("needsResendConfirm" in result && result.needsResendConfirm) {
          // Not awaited here: the question stays open for as long as the owner likes.
          void confirm(resendQuestion(platformName, "Send it again")).then((yes) => {
            if (yes) save(true);
          });
          return;
        }
        if ("error" in result && typeof result.error === "string") {
          setError(result.error);
          toast.error("Could not update", { description: result.error });
          (onRefused ?? onSaved)();
          return;
        }
        // The saved time may differ from the one typed: a taken minute moves it on.
        let when: string | null = null;
        let moved = false;
        if ("scheduledFor" in result) {
          const next = DateTime.fromISO(result.scheduledFor, { zone: "utc" }).setZone(result.timezone);
          when = next.toFormat("cccc d LLLL yyyy 'at' HH:mm");
          moved = next.toFormat("HH:mm") !== time;
          setSaved({ from: scheduledFor, to: result.scheduledFor });
        }
        if (moved) {
          toast.info("Moved to the next free time", { description: `Scheduled for ${when}.`, durationMs: 9000 });
        }
        // Warn but do not block: the new time is already saved. The copy is
        // frozen at generation while the image label is recomputed at publish,
        // so a move can leave the two contradicting each other.
        if ("warning" in result && typeof result.warning === "string" && result.warning) {
          toast.info("Schedule updated, but check the copy", { description: result.warning, durationMs: 9000 });
        } else if ("awaitingApproval" in result && result.awaitingApproval) {
          // A draft only moves; nothing goes out until it is approved.
          toast.success("Draft moved", {
            description: when ? `It goes out ${channel} on ${when} once you approve it.` : "It goes out at the new time once you approve it.",
          });
        } else if (!moved) {
          toast.success("Schedule updated", when ? { description: `It goes out ${channel} on ${when}.` } : undefined);
        }
        setEditing(false);
        onSaved();
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        setError("We could not update the time. Please try again.");
        toast.error("Could not update", { description: "Please try again." });
        (onRefused ?? onSaved)();
      }
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow text-[var(--c-ink-3)]">Time</h3>
        {canEdit && !editing && (
          <Button type="button" variant="ghost" size="sm" className="max-md:min-h-11" icon={Pencil} aria-label="Edit time" onClick={open}>
            Edit
          </Button>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="date"
              aria-label="Date"
              value={date}
              min={minDate}
              onChange={(e) => setDate(e.target.value)}
              disabled={isPending}
              className={INPUT_CLASS}
            />
            <input
              type="time"
              aria-label="Time"
              value={time}
              step={60}
              onChange={(e) => setTime(e.target.value)}
              disabled={isPending}
              className={INPUT_CLASS}
            />
          </div>
          <p className="text-xs text-[var(--c-ink-3)]">Timezone: {timezone.replace(/_/g, " ")}</p>
          {error && <p role="alert" className="text-sm text-[var(--c-claret)]">{error}</p>}
          <div className="flex gap-2">
            <Button type="button" variant="primary" size="sm" className="max-md:min-h-11" icon={Check} onClick={() => save()} disabled={isPending || !date || !time}>
              {isPending ? "Saving…" : "Save"}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="max-md:min-h-11" icon={X} onClick={() => setEditing(false)} disabled={isPending}>
              Cancel
            </Button>
          </div>
        </div>
      ) : currentDt ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="size-3.5 text-[var(--c-ink-3)]" aria-hidden />
            {currentDt.toFormat("cccc d LLLL yyyy")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock className="size-3.5 text-[var(--c-ink-3)]" aria-hidden />
            {currentDt.toFormat("HH:mm")}
          </span>
        </div>
      ) : (
        <p className="text-sm text-[var(--c-ink-3)]">Not scheduled</p>
      )}
      {confirmDialog}
    </div>
  );
}
