/**
 * The one way the ads code talks to Meta's Graph API: every call has a time limit, and only a
 * read (GET) is ever retried. A write that times out may still have happened, so repeating it
 * could create a second campaign and spend the budget twice.
 */

export const META_TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = [500, 1500];
// Meta's "try again later" and rate-limit codes.
const RETRYABLE_CODES = new Set([1, 2, 4, 17, 341, 613, 80004]);

export class MetaTimeoutError extends Error {
  constructor() {
    super('Meta did not answer in time. Check the campaign before trying again.');
    this.name = 'MetaTimeoutError';
  }
}

async function fetchOnce(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(META_TIMEOUT_MS) });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new MetaTimeoutError();
    throw error;
  }
}

/** Fetch with a time limit. Returns the response and its parsed JSON body. */
export async function metaFetch(url: string, init: RequestInit): Promise<{ res: Response; json: unknown }> {
  const retryable = (init.method ?? 'GET') === 'GET';

  for (let attempt = 0; ; attempt++) {
    const canRetry = retryable && attempt < RETRY_DELAYS_MS.length;
    try {
      const res = await fetchOnce(url, init);
      const json: unknown = await res.json();
      const code = (json as { error?: { code?: number } } | null)?.error?.code;
      if (!canRetry || !(res.status >= 500 || (code !== undefined && RETRYABLE_CODES.has(code)))) {
        return { res, json };
      }
    } catch (error) {
      if (!canRetry) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}
