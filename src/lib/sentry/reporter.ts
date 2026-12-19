// How a logged error reaches Sentry without the logger knowing Sentry. The server's start
// (src/instrumentation.ts) puts a reporter here; with none, which is every test, script and build
// without a DSN, nothing happens. Kept on globalThis because the build gives the start-up file and the
// routes their own copies of a module. Reporting is never waited for and can never throw.

export interface ErrorReport {
  message: string;
  /** The thrown value, when the caller passed one. */
  error?: Error;
  correlationId?: string;
  /** Free-form, so it is scrubbed (key names and text) before it leaves: src/lib/sentry/scrub.ts. */
  metadata?: Record<string, unknown>;
}

export type ErrorReporter = (report: ErrorReport) => void;

const PLACE = Symbol.for("cheersai.error-reporter");
type Holder = { [PLACE]?: ErrorReporter };

export function setErrorReporter(reporter: ErrorReporter | undefined): void {
  (globalThis as Holder)[PLACE] = reporter;
}

export function reportLoggedError(report: ErrorReport): void {
  try {
    (globalThis as Holder)[PLACE]?.(report);
  } catch {
    // The log line is written already. A fault in the reporting is not the app's fault.
  }
}
