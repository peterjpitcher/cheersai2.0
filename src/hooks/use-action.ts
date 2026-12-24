'use client';

import { unstable_rethrow } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';

import { appToast } from '@/components/providers/toast-provider';
import { reportBrowserError } from '@/lib/sentry/browser';

export const UNCONFIRMED_MESSAGE = 'We could not confirm that. Refresh the page to check before trying again.';

/**
 * For a handler that keeps its own busy state: report a call that threw, show a
 * toast and answer the plain sentence to put on the screen. Next.js redirects
 * are passed on.
 */
export function callFailed(error: unknown, fallback: string = UNCONFIRMED_MESSAGE): string {
  unstable_rethrow(error);
  reportBrowserError(error);
  appToast.error(fallback);
  return fallback;
}

/**
 * Call a server action from a button. The busy state is always cleared, and a
 * call that throws (a dropped connection, a server fault) shows a toast instead
 * of failing silently. A returned `{ error }` is the caller's to show.
 *
 * `run` answers undefined when the call threw, or when one is already running.
 */
export function useAction(): {
  pending: boolean;
  run: <R>(task: () => Promise<R>, fallback?: string) => Promise<R | undefined>;
} {
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  const run = useCallback(async <R,>(task: () => Promise<R>, fallback: string = UNCONFIRMED_MESSAGE) => {
    if (busy.current) return undefined;
    busy.current = true;
    setPending(true);
    try {
      return await task();
    } catch (error) {
      callFailed(error, fallback);
      return undefined;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, []);

  return { pending, run };
}
