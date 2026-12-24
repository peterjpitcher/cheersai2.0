'use client';

import { useEffect } from 'react';

import { reportBrowserError } from '@/lib/sentry/browser';

/**
 * Shown when the root layout itself fails, in place of it, so the stylesheet may not be there: plain
 * inline styles, with the brand colours written out.
 */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    reportBrowserError(error, false);
  }, [error]);

  return (
    <html lang="en-GB">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif' }}>
        <main style={{ maxWidth: 480, margin: '0 auto', padding: 24, textAlign: 'center' }}>
          <h1 style={{ fontSize: 22 }}>Something went wrong</h1>
          <p>Nothing has been lost. Try again, and tell us if it keeps happening.</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ padding: '10px 20px', fontSize: 16, borderRadius: 999, border: 0, background: '#DC6803', color: 'white' }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
