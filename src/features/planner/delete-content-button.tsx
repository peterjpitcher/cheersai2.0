"use client";

import { useTransition } from "react";

import { deletePlannerContent, restorePlannerContent } from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";

interface DeleteContentButtonProps {
  contentId: string;
  className?: string;
}

export function DeleteContentButton({ contentId, className }: DeleteContentButtonProps) {
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  const handleDelete = () => {
    const confirmed = window.confirm(
      "Delete this post? It moves to Trash, where you can restore it. If it has already been posted, it stays where it was posted.",
    );
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await deletePlannerContent({ contentId });
        if ("error" in result) {
          toast.error("Could not delete post", { description: result.error });
          return;
        }
        const handleUndo = () =>
          startTransition(async () => {
            try {
              const restored = await restorePlannerContent({ contentId });
              toast.success("Post restored", { description: restored?.notice ?? "The post is back in your planner." });
            } catch {
              // A thrown server action reaches the browser as technical text: never show it.
              const message = "Please try again.";
              toast.error("Could not restore post", { description: message });
            }
          });

        toast.success("Post moved to trash", {
          description: "Undo within 10 seconds or restore later from the Trash section.",
          durationMs: 10_000,
          action: {
            label: "Undo",
            onClick: handleUndo,
          },
        });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error("Could not delete post", { description: message });
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleDelete}
      className={
        className ??
        "rounded-full border border-rose-200 px-3 py-1 text-[11px] font-semibold text-rose-700 transition hover:border-rose-400 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60"
      }
      disabled={isPending}
    >
      {isPending ? "Deleting…" : "Delete"}
    </button>
  );
}
