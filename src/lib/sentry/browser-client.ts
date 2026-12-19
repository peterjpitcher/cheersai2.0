// Sentry in the browser. Never imported directly: src/lib/sentry/browser.ts fetches it after a first
// error, so that no page carries it until something has gone wrong.
import {
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
} from "@sentry/nextjs";
import { sentryOptions } from "./options";

/** The app's own route, so that the browser talks only to the app (src/app/api/monitoring/route.ts). */
const TUNNEL = "/api/monitoring";

init({
  ...sentryOptions(),
  tunnel: TUNNEL,
  // In place of Sentry's own list, which also wraps every timer, listener and fetch and notes every tap.
  defaultIntegrations: [
    eventFiltersIntegration(),
    linkedErrorsIntegration(),
    dedupeIntegration(),
    httpContextIntegration(),
  ],
});

export function send(error: unknown, handled: boolean): void {
  captureException(error, { mechanism: { handled, type: "generic" } });
}
