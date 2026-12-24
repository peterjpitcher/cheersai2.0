'use client';

/**
 * Counts views and taps on a public page, and refreshes a page left open.
 * One listener covers every link marked with data-tap, including those that
 * arrive after the first response. sendBeacon survives the page being left.
 */

import { useEffect } from 'react';

const ENDPOINT = '/api/link-page/track';
const STALE_AFTER_MS = 60 * 60 * 1000;
const DOUBLE_TAP_MS = 200;

function send(payload: Record<string, string | undefined>): void {
  const body = JSON.stringify(payload);
  // A count that cannot be sent is dropped: the visitor's link still opens.
  if (navigator.sendBeacon?.(ENDPOINT, body)) return;
  void fetch(ENDPOINT, { method: 'POST', body, keepalive: true }).catch(() => {});
}

export function TapCounter({ slug }: { slug: string }): null {
  useEffect(() => {
    send({ slug, type: 'view', referrer: document.referrer.slice(0, 500) || undefined });

    const loadedAt = Date.now();
    let lastTap = 0;

    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[data-tap]') : null;
      if (!(link instanceof HTMLElement) || Date.now() - lastTap < DOUBLE_TAP_MS) return;
      lastTap = Date.now();
      send({
        slug,
        type: 'tap',
        kind: link.dataset.tap,
        id: link.dataset.tapId,
        referrer: document.referrer.slice(0, 500) || undefined,
      });
    };

    // Dates and offers move on. A page left open is reloaded when somebody
    // comes back to it, never while they are reading it.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt > STALE_AFTER_MS) {
        window.location.reload();
      }
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [slug]);

  return null;
}
