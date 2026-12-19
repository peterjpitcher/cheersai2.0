import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setErrorReporter } from "../sentry/reporter";
import { log } from "./index";

beforeEach(() => {
  for (const method of ["error", "warn", "log"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => {
  setErrorReporter(undefined);
  vi.restoreAllMocks();
});

describe("log.error and the error reporter", () => {
  it("should hand an error to the reporter with its message, metadata and correlation id", () => {
    const reporter = vi.fn();
    setErrorReporter(reporter);
    const error = new Error("boom");
    log.error("It failed", error, { provider: "facebook" });

    expect(reporter).toHaveBeenCalledExactlyOnceWith({
      message: "It failed",
      error,
      correlationId: expect.any(String),
      metadata: { provider: "facebook" },
    });
  });

  it("should not report warnings or lower", () => {
    const reporter = vi.fn();
    setErrorReporter(reporter);
    log.warn("w");
    log.info("i");
    log.debug("d");
    expect(reporter).not.toHaveBeenCalled();
  });

  it("should still write the line, and not throw, when the reporter throws", () => {
    setErrorReporter(() => {
      throw new Error("sentry is broken");
    });
    expect(() => log.error("It failed", new Error("boom"))).not.toThrow();
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("should do nothing extra with no reporter", () => {
    expect(() => log.error("It failed")).not.toThrow();
  });
});
