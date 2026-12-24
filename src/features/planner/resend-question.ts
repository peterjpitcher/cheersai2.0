import type { ConfirmOptions } from "@/components/ui/confirm-dialog";

/** Asked before anything sends a post that may already be out. */
export function resendQuestion(platformName: string, confirmLabel: string): ConfirmOptions {
  return {
    title: `${confirmLabel}?`,
    description: `Check ${platformName} first. If the post is already there, sending it again will post it twice.`,
    confirmLabel,
  };
}
