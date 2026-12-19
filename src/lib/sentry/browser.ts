// The browser's half of error reporting, small enough for every screen. Sentry itself is fetched after
// the first error and not before, so a page with nothing wrong never loads it. Nothing here throws,
// and nothing on a screen waits for it. Does nothing at all in a build without a DSN.
import { getSentrySettings } from "./settings";

type Waiting = { error: unknown; handled: boolean };

const MOST_WAITING = 5;
const waiting: Waiting[] = [];

// Having no connection is a fault the person can see, and the report of it could not be sent anyway.
const NO_CONNECTION = /^(?:Load failed|Failed to fetch|NetworkError\b|The network connection was lost)/;

function isExpected(error: unknown): boolean {
  // jsdom and older Safari do not count a DOMException as an Error.
  if (!(error instanceof Error || error instanceof DOMException)) return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  if (error.name === "TypeError" && NO_CONNECTION.test(error.message)) return true;
  // A fault on the server, which the server has reported with its real words.
  return "digest" in error && Boolean(error.digest);
}

async function sendWaiting(): Promise<void> {
  try {
    const client = await import("./browser-client");
    for (const { error, handled } of waiting.splice(0)) client.send(error, handled);
  } catch {
    // Not fetched, or it threw: what is waiting goes with the next error.
  }
}

/** `handled` is false for an error nothing caught. */
export function reportBrowserError(error: unknown, handled = true): void {
  try {
    if (!getSentrySettings().enabled || isExpected(error)) return;
    if (waiting.length >= MOST_WAITING) waiting.shift();
    waiting.push({ error, handled });
    void sendWaiting();
  } catch {
    // Reporting is never the page's fault.
  }
}

/** Listens for errors nothing caught. Called once, from src/instrumentation-client.ts. */
export function startBrowserReporting(): void {
  if (!getSentrySettings().enabled) return;
  addEventListener("error", (event) => {
    // A picture or script that did not load has no error, and neither has another site's script.
    if (event.error) reportBrowserError(event.error, false);
  });
  addEventListener("unhandledrejection", (event) => reportBrowserError(event.reason, false));
}
