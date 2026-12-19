import { afterEach, describe, expect, it, vi } from "vitest";
import { reportLoggedError, setErrorReporter } from "./reporter";

afterEach(() => setErrorReporter(undefined));

describe("reportLoggedError", () => {
  it("should do nothing with no reporter", () => {
    expect(() => reportLoggedError({ message: "x" })).not.toThrow();
  });

  it("should hand the report to the reporter", () => {
    const reporter = vi.fn();
    setErrorReporter(reporter);
    reportLoggedError({ message: "x", correlationId: "c" });
    expect(reporter).toHaveBeenCalledExactlyOnceWith({ message: "x", correlationId: "c" });
  });

  it("should not throw when the reporter does", () => {
    setErrorReporter(() => {
      throw new Error("sentry is broken");
    });
    expect(() => reportLoggedError({ message: "x" })).not.toThrow();
  });
});
