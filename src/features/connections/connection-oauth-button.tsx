"use client";

import { useTransition } from "react";

import { initiateOAuthConnect } from "@/app/(app)/connections/actions";
import { initiateGoogleConnect } from "@/app/(app)/connections/google-actions";
import { initiateLinkedInConnect } from "@/app/(app)/connections/linkedin-actions";
import { initiatePinterestConnect } from "@/app/(app)/connections/pinterest-actions";
import { useToast } from "@/components/providers/toast-provider";
import type { MetaPlatform } from '@/lib/platforms/registry';

interface ConnectionOAuthButtonProps {
  provider: MetaPlatform | "gbp" | "linkedin" | "pinterest";
  /** False when nothing is stored yet (never connected, or disconnected). */
  hasAccessToken: boolean;
  /** Overrides the status wording (for example "Change board"). */
  label?: string;
}

const TRY_AGAIN = "Please try again.";

export function ConnectionOAuthButton({ provider, hasAccessToken, label: ownLabel }: ConnectionOAuthButtonProps) {
  const [isPending, startTransition] = useTransition();
  const toast = useToast();

  // Facebook and Instagram both sign in through Facebook; the others have their own.
  const ownSignIn = { gbp: "Google", linkedin: "LinkedIn", pinterest: "Pinterest", facebook: null, instagram: null }[provider];
  const failedTitle = `Could not open ${ownSignIn ?? "Facebook"}`;
  const accessibleName = ownSignIn ?? provider;

  const handleClick = () => {
    startTransition(async () => {
      try {
        const result =
          provider === "gbp"
            ? await initiateGoogleConnect()
            : provider === "linkedin"
              ? await initiateLinkedInConnect()
              : provider === "pinterest"
                ? await initiatePinterestConnect()
                : await initiateOAuthConnect(provider);
        if (!result?.success || !result?.redirectUrl) {
          toast.error(failedTitle, { description: result?.error ?? TRY_AGAIN });
          return;
        }
        toast.success("Opening the sign-in page…");
        window.location.href = result.redirectUrl;
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error(failedTitle, { description: TRY_AGAIN });
      }
    });
  };

  // "Reconnect" only makes sense for a stored connection; a venue connecting for
  // the first time (or after disconnecting) sees "Connect".
  const label = ownLabel ?? (hasAccessToken ? "Reconnect" : "Connect");

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      aria-label={`${label} for ${accessibleName}`}
      className="min-h-11 rounded-full border px-4 py-2 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
      style={{ borderColor: "var(--c-ink)", backgroundColor: "var(--c-ink)" }}
    >
      {isPending ? "Redirecting…" : label}
    </button>
  );
}
