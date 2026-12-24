"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

import { env } from "@/env";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { setLinkInBioPublished } from "@/app/(app)/settings/actions";
import type { LinkInBioProfile } from "@/lib/link-in-bio/types";

const PUBLIC_URL_ORIGIN = env.client.NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "");

/** Whether the saved page is online, its address, and the buttons to publish, unpublish and copy. */
export function LinkInBioPublish({ profile }: { profile: LinkInBioProfile | null }) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();

  if (!profile) {
    return (
      <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
        Save your page details below first. Then you can publish it and copy its address.
      </p>
    );
  }

  const url = `${PUBLIC_URL_ORIGIN}/l/${profile.slug}`;
  const published = profile.isPublished;

  const change = () => {
    startTransition(async () => {
      const failed = published ? "Could not unpublish your page" : "Could not publish your page";
      try {
        const result = await setLinkInBioPublished(!published);
        if (result.error !== undefined) {
          toast.error(failed, { description: result.error });
          return;
        }
        router.refresh();
        toast.success(published ? "Page unpublished" : "Page published");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error(failed, { description: "Please try again." });
      }
    });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Address copied");
    } catch {
      toast.error("Could not copy the address", { description: "Press and hold the address to copy it." });
    }
  };

  return (
    <div
      className="space-y-3 p-4"
      style={{ border: "1px solid var(--c-line)", borderRadius: "var(--r-xl)", backgroundColor: "var(--c-paper)" }}
    >
      <p className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>
        {published ? "Your page is published" : "Your page is not published, so visitors cannot see it"}
      </p>
      {published ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex min-h-11 items-center break-all text-base underline underline-offset-4"
          style={{ color: "var(--c-ink)" }}
        >
          {url}
        </a>
      ) : (
        <p className="break-all text-base" style={{ color: "var(--c-ink-3)" }}>{url}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="min-h-11" variant={published ? "outline" : "primary"} disabled={isPending} onClick={change}>
          {isPending ? "Working…" : published ? "Unpublish" : "Publish"}
        </Button>
        <Button type="button" className="min-h-11" variant="outline" onClick={() => void copy()}>
          Copy address
        </Button>
      </div>
    </div>
  );
}
