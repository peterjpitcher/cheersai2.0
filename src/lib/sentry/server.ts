// Sentry on the server. Loaded only by src/instrumentation.ts, and only when a DSN is set. Server only.
import * as Sentry from "@sentry/nextjs";
import type { ErrorEvent } from "@sentry/nextjs";
import { after } from "next/server";
import { sentryOptions } from "./options";
import { setErrorReporter, type ErrorReport } from "./reporter";

const FLUSH_MS = 2_000;

// Sentry's other parts watch every request, query and fetch to time them. The app wants none of that
// wrapped round a publish. CaptureConsole is added below, not kept from the defaults.
const KEPT_INTEGRATIONS = new Set([
  "InboundFilters",
  "EventFilters",
  "FunctionToString",
  "LinkedErrors",
  "Dedupe",
  "ContextLines",
  "Context",
  "OnUncaughtException",
  "OnUnhandledRejection",
]);

/** The line our own logger writes to the console: it reaches Sentry through the logger, once. */
const LOGGER_LINE = '{"level":';

function isLoggerLine(event: ErrorEvent): boolean {
  return [event.message, event.logentry?.message].some((text) => text?.startsWith(LOGGER_LINE));
}

// Node writes this to stderr on a cold start on Vercel, and console capture would report it as an error.
// It is harmless. Only this one notice: any other ExperimentalWarning is still sent.
const NODE_LOADER_NOTICE =
  /^\(node:\d+\) ExperimentalWarning: vm\.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature and might change at any time(?:\n|$)/;

/** True for Node's start-up loader notice as console capture reports it. */
export function isNodeLoaderNotice(event: ErrorEvent): boolean {
  const first = event.exception?.values?.[0];
  return (
    event.platform === "node" &&
    first?.mechanism?.type === "auto.core.capture_console" &&
    [event.message, first.value].some((text) => NODE_LOADER_NOTICE.test(text ?? ""))
  );
}

/** A server may be frozen once it has answered, so what is waiting goes first. The answer does not wait. */
function sendAfterAnswering(): void {
  try {
    after(async () => {
      await Sentry.flush(FLUSH_MS);
    });
  } catch {
    // Not inside a request: Sentry sends in its own time.
  }
}

function report({ message, error, correlationId, metadata }: ErrorReport): void {
  // The metadata is free-form: scrubEvent scrubs extra by key name and by text before anything is sent.
  const context = {
    tags: correlationId ? { correlationId } : undefined,
    extra: { logMessage: message, ...metadata },
  };
  if (error) Sentry.captureException(error, context);
  else Sentry.captureMessage(message, { ...context, level: "error" });
}

export function startServerReporting(): void {
  const options = sentryOptions();
  Sentry.init({
    ...options,
    beforeSend(event) {
      if (isLoggerLine(event) || isNodeLoaderNotice(event)) return null;
      const kept = options.beforeSend(event);
      // Here and not in report(), so that a direct console.error or a thrown error is sent in time too.
      if (kept) sendAfterAnswering();
      return kept;
    },
    enableOpenTelemetrySetup: false,
    integrations: (defaults) => [
      ...defaults.filter(({ name }) => KEPT_INTEGRATIONS.has(name)),
      // The app has about 160 direct console.error calls, which the logger never sees.
      Sentry.captureConsoleIntegration({ levels: ["error"] }),
    ],
  });
  setErrorReporter(report);
}

export const captureRequestError = Sentry.captureRequestError;
