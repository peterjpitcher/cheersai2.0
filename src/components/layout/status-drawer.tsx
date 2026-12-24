"use client";

import { type ReactNode } from "react";
import { BellRing } from "lucide-react";

import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

interface StatusDrawerProps {
  feed: ReactNode;
}

export function StatusDrawer({ feed }: StatusDrawerProps) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-2 rounded-full max-md:min-h-11 border border-[var(--c-ink)] bg-[var(--c-ink)] px-4 py-2 text-xs font-semibold uppercase tracking-wide text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--c-ink)]/40 hover:bg-[var(--c-ink)]/90"
        >
          <BellRing className="h-4 w-4" aria-hidden="true" />
          Live activity
        </button>
      </SheetTrigger>
      <SheetContent aria-describedby={undefined} className="flex w-full max-w-md flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <header className="border-b border-[var(--c-line)] bg-[var(--c-paper)] px-6 py-5 pr-14">
          <SheetTitle>Live activity</SheetTitle>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>What has been posted and anything that needs you.</p>
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-6 text-sm" style={{ color: "var(--c-ink)" }}>
          <div className="space-y-4">{feed}</div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
