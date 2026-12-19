// Run by Next.js when the server starts, and for every error a page, route or action throws. Both do
// nothing without a DSN, and neither can stop the app: an error thrown by register() would stop the
// server from starting.
import type { Instrumentation } from "next";
import { getSentrySettings } from "./lib/sentry/settings";

export async function register(): Promise<void> {
  if (!getSentrySettings().enabled) return;
  try {
    const { startServerReporting } = await import("./lib/sentry/server");
    startServerReporting();
  } catch {
    // The app runs without error reporting.
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (!getSentrySettings().enabled) return;
  try {
    const { captureRequestError } = await import("./lib/sentry/server");
    captureRequestError(error, request, context);
  } catch {
    // The same.
  }
};
