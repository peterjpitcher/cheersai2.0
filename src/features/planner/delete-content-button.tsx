"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

import { deletePlannerContent, restorePlannerContent } from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";

interface DeleteContentButtonProps {
  contentId: string;
  className?: string;
  /** What is being deleted, as the owner knows it. */
  noun?: "post" | "draft";
}

export function DeleteContentButton({ contentId, className, noun = "post" }: DeleteContentButtonProps) {
  const Noun = noun === "draft" ? "Draft" : "Post";
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const handleDelete = async () => {
    const confirmed = await confirm({
      title: `Delete this ${noun}?`,
      description:
        noun === "draft"
          ? "It moves to Trash, where you can restore it for 7 days."
          : "It moves to Trash, where you can restore it. If it has already been posted, it stays where it was posted.",
      confirmLabel: "Delete",
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await deletePlannerContent({ contentId });
        if ("error" in result) {
          toast.error(`Could not delete ${noun}`, { description: result.error });
          router.refresh();
          return;
        }
        const handleUndo = () =>
          startTransition(async () => {
            try {
              const restored = await restorePlannerContent({ contentId });
              if (restored && "error" in restored && restored.error) {
                toast.error(`Could not restore ${noun}`, { description: restored.error });
                router.refresh();
                return;
              }
              toast.success(`${Noun} restored`, { description: restored?.notice ?? `The ${noun} is back.` });
            } catch {
              // A thrown server action reaches the browser as technical text: never show it.
              const message = "Please try again.";
              toast.error(`Could not restore ${noun}`, { description: message });
              router.refresh();
            }
          });

        toast.success(`${Noun} moved to Trash`, {
          description: "Undo within 10 seconds, or restore it later from Trash in the planner.",
          durationMs: 10_000,
          action: {
            label: "Undo",
            onClick: handleUndo,
          },
        });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error(`Could not delete ${noun}`, { description: message });
        router.refresh();
      }
    });
  };

  return (
    <>
    <button
      type="button"
      onClick={handleDelete}
      className={
        className ??
        "rounded-full border border-rose-200 px-3 py-1 text-[11px] font-semibold text-rose-700 transition hover:border-rose-400 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 max-md:px-4 max-md:text-sm"
      }
      disabled={isPending}
    >
      {isPending ? "Deleting…" : "Delete"}
    </button>
    {confirmDialog}
    </>
  );
}
