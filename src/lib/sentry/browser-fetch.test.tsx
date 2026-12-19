// @vitest-environment jsdom
// The lazy load failing: the SDK file cannot be fetched at all.
import { describe, expect, it, vi } from "vitest";

vi.mock("./settings", () => ({ getSentrySettings: () => ({ enabled: true }) }));
vi.mock("./browser-client", () => {
  throw new Error("chunk failed to load");
});

import { reportBrowserError } from "./browser";

describe("reportBrowserError when Sentry cannot be fetched", () => {
  it("should not throw, and the page carries on", async () => {
    expect(() => reportBrowserError(new Error("made up"))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(() => reportBrowserError(new Error("again"))).not.toThrow();
  });
});
