"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

import type { ConfirmOptions } from "@/components/ui/confirm-dialog";

const QUESTION: ConfirmOptions = {
  title: "Leave without saving?",
  description: "Your changes to the caption are not saved.",
  confirmLabel: "Leave",
};

/** Takes the next step through history without the router hearing of it. */
function stepBackUnheard(): void {
  window.addEventListener("popstate", (event) => event.stopImmediatePropagation(), { capture: true, once: true });
  window.history.back();
}

/**
 * Asks before a link, Back, a reload or a closed tab throws away unsaved text.
 *
 * Back cannot be refused once pressed, so while text is unsaved there is one
 * extra history entry for the same page: Back lands on the page it was on, and
 * the question is asked there.
 */
export function useUnsavedGuard(dirty: boolean, confirm: (options: ConfirmOptions) => Promise<boolean>): void {
  const router = useRouter();
  const latest = useRef({ router, confirm });
  useEffect(() => {
    latest.current = { router, confirm };
  });

  useEffect(() => {
    if (!dirty) return;

    const guarded = window.location.href;
    let extraEntry = false;
    const addEntry = () => {
      window.history.pushState(window.history.state, "", guarded);
      extraEntry = true;
    };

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
      void latest.current.confirm(QUESTION).then((leave) => {
        if (!leave) return;
        const to = `${url.pathname}${url.search}`;
        // The new page takes the extra entry's place.
        if (extraEntry) {
          extraEntry = false;
          latest.current.router.replace(to);
        } else {
          latest.current.router.push(to);
        }
      });
    };
    // Captured, so the router never acts on a Back press that is being asked about.
    const onBack = (event: PopStateEvent) => {
      if (!extraEntry) return;
      extraEntry = false;
      event.stopImmediatePropagation();
      void latest.current.confirm(QUESTION).then((leave) => {
        if (!leave) {
          addEntry();
          return;
        }
        window.removeEventListener("popstate", onBack, true);
        window.history.back();
      });
    };

    addEntry();
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("popstate", onBack, true);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("popstate", onBack, true);
      document.removeEventListener("click", onClick, true);
      // Saved or closed while still here: take the extra entry away again.
      if (extraEntry && window.location.href === guarded) stepBackUnheard();
    };
  }, [dirty]);
}
