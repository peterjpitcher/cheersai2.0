'use client';

import Link from 'next/link';
import { useEffect } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { reportBrowserError } from '@/lib/sentry/browser';

export interface RouteErrorProps {
  error: Error & { digest?: string };
  retry: () => void;
}

const PANEL = 'mx-auto flex w-full max-w-md flex-col items-center gap-3 px-4 py-16 text-center font-sans';

/** A page or a layout failed: say so, keep the navigation where it exists, and offer another go. */
export function RouteError({ error, retry, title }: RouteErrorProps & { title: string }) {
  useEffect(() => {
    reportBrowserError(error);
  }, [error]);

  return (
    <div role="alert" className={PANEL}>
      <h1 className="text-lg font-semibold" style={{ color: 'var(--c-ink)' }}>{title}</h1>
      <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>
        Nothing has been lost. This is usually temporary.
      </p>
      <Button type="button" className="min-h-11" onClick={() => retry()}>
        Try again
      </Button>
    </div>
  );
}

export function RouteNotFound({ title, text, href, linkText }: { title: string; text: string; href: string; linkText: string }) {
  return (
    <div className={PANEL}>
      <h1 className="text-lg font-semibold" style={{ color: 'var(--c-ink)' }}>{title}</h1>
      <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>{text}</p>
      <Button asChild className="min-h-11">
        <Link href={href}>{linkText}</Link>
      </Button>
    </div>
  );
}

export function RouteLoading() {
  return (
    <div role="status" aria-live="polite" className="flex w-full flex-col gap-4 py-4">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-8 w-2/3 max-w-xs" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

/** One part of a page could not be read. The rest of the page carries on. */
export function PanelError({ what }: { what: string }) {
  return (
    <p role="alert" className="rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--c-claret)', color: 'var(--c-ink)' }}>
      {what} could not be loaded. Refresh the page to try again.
    </p>
  );
}
