"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import type { ConfirmOptions } from "@/components/ui/confirm-dialog";

/** Asks before a link, a reload or a closed tab throws away unsaved text. */
export function useUnsavedGuard(dirty: boolean, confirm: (options: ConfirmOptions) => Promise<boolean>): void {
  const router = useRouter();

  useEffect(() => {
    if (!dirty) return;

    const onUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    // Captured on the document, so it runs before the link's own handler.
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank") return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      event.preventDefault();
      event.stopPropagation();
      void confirm({
        title: "Leave without saving?",
        description: "Your changes to the caption are not saved.",
        confirmLabel: "Leave",
      }).then((leave) => {
        if (leave) router.push(`${url.pathname}${url.search}`);
      });
    };

    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [confirm, dirty, router]);
}
