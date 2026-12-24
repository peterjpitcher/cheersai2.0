"use client";

import { useEffect, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { useToast } from "@/components/providers/toast-provider";
import { CONNECT_MESSAGES } from "@/lib/connections/messages";
import { toastMessageFor } from "@/lib/connections/toast-messages";

/** The only provider names a toast shows. Google's key ("gbp") is never shown. */
const PROVIDER_NAMES = new Map<string, string>([
  ["facebook", "facebook"],
  ["instagram", "instagram"],
  ["linkedin", "LinkedIn"],
  ["pinterest", "Pinterest"],
  ["gbp", "Google"],
]);

export function ConnectionOAuthHandler() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    const errorParam = searchParams.get("error");
    const provider = searchParams.get("provider");
    // The address carries a code, never words to show.
    const message = toastMessageFor(searchParams.get("message"));
    const providerName = provider ? PROVIDER_NAMES.get(provider) : undefined;
    const oauthStatus = searchParams.get("oauth");

    if (!provider && !oauthStatus && !errorParam) return;

    if (oauthStatus === "success" && provider) {
      startTransition(async () => {
        // A Page choice can add a note, for example that Instagram moved with Facebook.
        toast.success(providerName ? `Connected ${providerName} successfully` : "Connected successfully", message ? { description: message } : undefined);
        router.replace("/connections");
      });
      return;
    }

    if (errorParam === "oauth_failed" || oauthStatus === "error") {
      const title = providerName
        ? `Could not connect ${providerName}`
        : "Could not finish connection";
      toast.error(title, {
        description: message ?? CONNECT_MESSAGES.cancelled,
      });
      router.replace("/connections");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.toString()]);

  return isPending ? (
    <p className="text-xs text-slate-500">Finalising connection...</p>
  ) : null;
}
