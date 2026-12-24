/**
 * How long the sender may take. Every outside call has a time-out, and a run
 * claims no job it might not finish. The numbers depend on each other, so they
 * are kept together and tests/publish-queue-limits.test.ts holds them to it.
 */

/** Tokens, containers and uploads: nothing is public yet, so a time-out only costs a retry. */
export const META_CALL_TIMEOUT_MS = 10_000;
/** The call that makes a post public. Generous: a time-out here leaves the owner to check. */
export const PUBLISH_CALL_TIMEOUT_MS = 30_000;
/** Pause between Instagram's publish tries, at most twice. */
export const PUBLISH_PAUSES_MS = 10_000;
export const MEDIA_FETCH_TIMEOUT_MS = 15_000;
export const RENDER_TIMEOUT_MS = 20_000;
/** The connection check after an unclear refusal: two calls. */
export const PROBE_TIMEOUT_MS = 5_000;
export const EMAIL_TIMEOUT_MS = 5_000;
/** Instagram wants a moment between making a container and publishing it. */
export const CONTAINER_DELAY_MS = 5_000;
/** Pause before writing a result again after a failed write; at most two. */
export const RESULT_WRITE_PAUSE_MS = 1_000;
/** Database and storage calls have no time-out of their own, so room is left for them. */
export const STORE_ALLOWANCE_MS = 10_000;
/** The check that a tournament post still matches its fixture. */
export const SCREENING_TIMEOUT_MS = 10_000;

/**
 * The most one job can spend waiting on outside calls (an Instagram post with a
 * banner): the screening check, render, two tries at the container, the delay,
 * publishing with its pauses, the two probes, the operator email, the pauses
 * between result writes and the allowance for the database and storage.
 */
export const WORST_JOB_MS = SCREENING_TIMEOUT_MS + RENDER_TIMEOUT_MS + 2 * META_CALL_TIMEOUT_MS + CONTAINER_DELAY_MS +
    PUBLISH_CALL_TIMEOUT_MS + PUBLISH_PAUSES_MS + 2 * PROBE_TIMEOUT_MS + EMAIL_TIMEOUT_MS +
    2 * RESULT_WRITE_PAUSE_MS + STORE_ALLOWANCE_MS;

/** The function's gateway stops waiting here. */
export const RUN_CEILING_MS = 150_000;
/** No job is claimed later than this into a run; the rest wait for the next minute. */
export const CLAIM_WINDOW_MS = 25_000;
/** A job claimed longer ago than this has no run left working on it. */
export const STUCK_AFTER_MINUTES = 15;
/** Brands sending at once. One brand's jobs go one after another. */
export const BRAND_POOL_SIZE = 4;

/** A feed post this far past its planned time is not sent. The other senders use the same. */
export const LATE_LIMIT_MS = 24 * 60 * 60 * 1000;
export const TOO_LATE_MESSAGE = "The post was more than a day late, so it was not sent.";

/** fetch that gives up. A given signal is used instead, to share one limit between calls. */
export function timedFetch(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
}

export function isTimeout(error: unknown): boolean {
    const name = (error as { name?: unknown } | null)?.name;
    return name === "TimeoutError" || name === "AbortError";
}
