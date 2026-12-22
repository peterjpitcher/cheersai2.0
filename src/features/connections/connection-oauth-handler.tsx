"use client";

import { useEffect, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { useToast } from "@/components/providers/toast-provider";
import { CONNECT_MESSAGES } from "@/lib/connections/messages";

/** The provider as the toast names it. Google's key ("gbp") is never shown. */
function providerName(provider: string): string {
  if (provider === "linkedin") return "LinkedIn";
  if (provider === "pinterest") return "Pinterest";
  return provider === "gbp" ? "Google" : provider;
}

export function ConnectionOAuthHandler() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    const errorParam = searchParams.get("error");
    const provider = searchParams.get("provider");
    const message = searchParams.get("message");
    const oauthStatus = searchParams.get("oauth");

    if (!provider && !oauthStatus && !errorParam) return;

    if (oauthStatus === "success" && provider) {
      startTransition(async () => {
        // A Page choice can add a note, for example that Instagram moved with Facebook.
        toast.success(`Connected ${providerName(provider)} successfully`, message ? { description: message } : undefined);
        router.replace("/connections");
      });
      return;
    }

    if (errorParam === "oauth_failed" || oauthStatus === "error") {
      const title = provider
        ? `Could not connect ${providerName(provider)}`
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
