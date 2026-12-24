"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

import { disconnectProvider } from "@/app/(app)/connections/actions";
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from "@/components/providers/toast-provider";
import { PLATFORM_LABELS, type MetaPlatform } from '@/lib/platforms/registry';

interface ConnectionDisconnectButtonProps {
  provider: MetaPlatform | "gbp" | "linkedin" | "pinterest";
}

const PLATFORM_NAMES = { ...PLATFORM_LABELS, gbp: "Google" } as const;

const TRY_AGAIN = "Please try again.";

export function ConnectionDisconnectButton({ provider }: ConnectionDisconnectButtonProps) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();
  const platform = PLATFORM_NAMES[provider];

  const { confirm, confirmDialog } = useConfirm();

  const handleClick = async () => {
    const confirmed = await confirm({
      title: `Disconnect ${platform}?`,
      description: `CheersAI will delete its access, and scheduled ${platform} posts will fail until you reconnect.`,
      confirmLabel: "Disconnect",
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        const result = await disconnectProvider(provider);
        if (!result.success) {
          toast.error(`Could not disconnect ${platform}`, { description: result.error ?? TRY_AGAIN });
          router.refresh();
          return;
        }
        toast.success(`${platform} disconnected`);
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error(`Could not disconnect ${platform}`, { description: TRY_AGAIN });
        router.refresh();
      }
    });
  };

  return (
    <>
    {confirmDialog}
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={isPending}
      aria-label={`Disconnect ${platform}`}
      className="min-h-11 rounded-full border px-4 py-2 text-sm font-semibold transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
      style={{ borderColor: "var(--c-claret)", color: "var(--c-claret)", backgroundColor: "var(--c-card)" }}
    >
      {isPending ? "Disconnecting…" : "Disconnect"}
    </button>
    </>
  );
}
