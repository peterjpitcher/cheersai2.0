"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  permanentlyDeleteAllTrashedPlannerContent,
  permanentlyDeletePlannerContent,
  restorePlannerContent,
} from "@/app/(app)/planner/actions";
import { useToast } from "@/components/providers/toast-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";

interface RestoreContentButtonProps {
  contentId: string;
  className?: string;
  /** Said when the restore changed nothing about the post. */
  restoredMessage?: string;
}

export function RestoreContentButton({
  contentId,
  className,
  restoredMessage = "The post is back in your planner.",
}: RestoreContentButtonProps) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  const handleRestore = () => {
    startTransition(async () => {
      try {
        const restored = await restorePlannerContent({ contentId });
        if (restored && "error" in restored && restored.error) {
          toast.error("Could not restore post", { description: restored.error });
          router.refresh();
          return;
        }
        toast.success("Post restored", { description: restored?.notice ?? restoredMessage });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error("Could not restore post", { description: message });
        router.refresh();
      }
    });
  };

  return (
    <button
      type="button"
      onClick={handleRestore}
      className={cn(
        "rounded-full border border-transparent bg-primary px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 max-md:px-4 max-md:text-sm",
        className,
      )}
      disabled={isPending}
    >
      {isPending ? "Restoring…" : "Restore"}
    </button>
  );
}

interface PermanentlyDeleteContentButtonProps {
  contentId: string;
  className?: string;
}

export function PermanentlyDeleteContentButton({ contentId, className }: PermanentlyDeleteContentButtonProps) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const handleDelete = async () => {
    const confirmed = await confirm({
      title: "Delete this post for good?",
      description: "It will be removed from CheersAI and cannot be restored.",
      confirmLabel: "Delete for good",
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await permanentlyDeletePlannerContent({ contentId });
        if (result && "error" in result && result.error) {
          toast.error("Could not delete", { description: result.error });
          router.refresh();
          return;
        }
        toast.success("Post deleted", { description: "The post has been removed permanently." });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error("Could not delete", { description: message });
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
          "rounded-full border border-rose-300 px-3 py-1 text-[11px] font-semibold text-rose-700 transition hover:border-rose-500 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 max-md:px-4 max-md:text-sm"
        }
        disabled={isPending}
      >
        {isPending ? "Deleting…" : "Delete for good"}
      </button>
      {confirmDialog}
    </>
  );
}

interface PermanentlyDeleteAllTrashButtonProps {
  className?: string;
}

export function PermanentlyDeleteAllTrashButton({ className }: PermanentlyDeleteAllTrashButtonProps) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const handleDeleteAll = async () => {
    const confirmed = await confirm({
      title: "Empty Trash?",
      description:
        "Every post in Trash that has not gone out will be removed for good and cannot be restored. Posts already sent are kept.",
      confirmLabel: "Empty Trash",
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await permanentlyDeleteAllTrashedPlannerContent({});
        const kept = result.keptCount
          ? ` ${result.keptCount === 1 ? "1 posted item was" : `${result.keptCount} posted items were`} kept as a record.`
          : "";
        if (!result.deletedCount) {
          router.refresh();
          toast.info(kept ? "Nothing was deleted" : "Trash is already empty", kept ? { description: kept.trim() } : undefined);
          return;
        }
        toast.success("Trash cleared", {
          description:
            (result.deletedCount === 1
              ? "1 post was deleted permanently."
              : `${result.deletedCount} posts were deleted permanently.`) + kept,
        });
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        const message = "Please try again.";
        toast.error("Could not clear trash", { description: message });
        router.refresh();
      }
    });
  };

  return (
    <>
      <button
        type="button"
        onClick={handleDeleteAll}
        className={cn(
          "rounded-full border border-rose-400 px-4 py-2 text-xs font-semibold text-rose-700 transition hover:border-rose-500 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11",
          className,
        )}
        disabled={isPending}
      >
        {isPending ? "Deleting all…" : "Empty Trash"}
      </button>
      {confirmDialog}
    </>
  );
}
