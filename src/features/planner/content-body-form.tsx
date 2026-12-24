"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { updatePlannerContentBody } from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";

const EDITABLE_STATUSES = new Set(["draft", "scheduled", "queued", "failed"]);

interface PlannerContentBodyFormProps {
  contentId: string;
  initialBody: string;
  status: string;
  placement: "feed" | "story";
}

export function PlannerContentBodyForm({ contentId, initialBody, status, placement }: PlannerContentBodyFormProps) {
  const isStory = placement === "story";
  const canEdit = !isStory && EDITABLE_STATUSES.has(status);
  const [body, setBody] = useState(initialBody);
  const [baseline, setBaseline] = useState(initialBody);
  const [shouldReturnToPlanner, setShouldReturnToPlanner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();

  const isDirty = body.trim() !== baseline.trim();
  const bodyLength = body.length;

  useEffect(() => {
    if (!shouldReturnToPlanner) return;
    const timeoutId = globalThis.setTimeout(() => {
      router.replace("/planner");
    }, 0);
    return () => globalThis.clearTimeout(timeoutId);
  }, [router, shouldReturnToPlanner]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || isPending) return;
    const trimmed = body.trim();
    if (!trimmed.length) {
      setError("Write something before saving.");
      return;
    }

    setError(null);
    setFeedback(null);

    startTransition(async () => {
      try {
        const result = await updatePlannerContentBody({ contentId, body: trimmed });
        if ("error" in result && result.error) {
          setError(result.error);
          toast.error("Save failed", { description: result.error });
          return;
        }
        setBaseline(trimmed);
        setBody(trimmed);
        setFeedback("Post copy saved");
        toast.success("Post copy updated", {
          description: "Your changes have been saved.",
        });
        setShouldReturnToPlanner(true);
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "We could not save your changes. Please try again.";
        setError(message);
        toast.error("Save failed", { description: message });
      }
    });
  };

  const handleReset = () => {
    setBody(baseline);
    setError(null);
    setFeedback(null);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <label className="flex flex-col gap-2 text-sm font-medium text-slate-700">
        Copy
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={10}
          disabled={!canEdit || isPending || isStory}
          placeholder={isStory ? "Stories publish without captions." : undefined}
          className="h-48 resize-y rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 shadow-sm transition focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100"
          onFocus={(e) => { e.currentTarget.style.borderColor = "var(--c-status-posted-fg)"; e.currentTarget.style.boxShadow = "0 0 0 2px color-mix(in srgb, var(--c-status-posted-fg) 30%, transparent)"; }}
          onBlur={(e) => { e.currentTarget.style.borderColor = ""; e.currentTarget.style.boxShadow = ""; }}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>{bodyLength.toLocaleString("en-GB")} characters</span>
        {isStory ? <span>Stories don’t require copy.</span> : !canEdit ? <span>This post can no longer be edited.</span> : null}
      </div>
      {!isStory ? (
        <div className="space-y-3">
          <div className="min-h-[1.25rem] text-xs text-rose-600">{error ?? ""}</div>
          <div className="min-h-[1.25rem] text-xs text-emerald-600">{feedback ?? ""}</div>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleReset}
                disabled={!isDirty || isPending}
                className="rounded-full border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-600 transition hover:border-slate-400 hover:text-slate-800 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400"
              >
                Reset
              </button>
            </div>
            <button
              type="submit"
              disabled={!canEdit || !isDirty || isPending}
              className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              style={{ backgroundColor: "var(--c-ink)" }}
            >
              {isPending ? "Saving…" : "Save changes"}
            </button>
          </div>
        </div>
      ) : null}
      {isStory ? (
        <div className="space-y-3">
          <div className="min-h-[1.25rem] text-xs text-rose-600">{error ?? ""}</div>
          <div className="min-h-[1.25rem] text-xs text-emerald-600">{feedback ?? ""}</div>
        </div>
      ) : null}
    </form>
  );
}
