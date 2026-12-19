// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { send, settings } = vi.hoisted(() => ({ send: vi.fn(), settings: { enabled: true } }));
vi.mock("./browser-client", () => ({ send }));
vi.mock("./settings", () => ({ getSentrySettings: () => settings }));

import { reportBrowserError, startBrowserReporting } from "./browser";

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  settings.enabled = true;
});
afterEach(() => {
  send.mockReset();
  vi.restoreAllMocks();
});

describe("reportBrowserError", () => {
  it("should send an error once Sentry has been fetched", async () => {
    const error = new Error("made up");
    reportBrowserError(error, false);
    expect(send).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(error, false));
  });

  it("should do nothing in a build without a DSN", async () => {
    settings.enabled = false;
    const listen = vi.spyOn(window, "addEventListener");
    startBrowserReporting();
    reportBrowserError(new Error("made up"));
    await settle();

    expect(listen).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["no connection, in Safari's words", new TypeError("Load failed")],
    ["no connection, in Chrome's words", new TypeError("Failed to fetch")],
    ["a read given up on", new DOMException("The operation timed out.", "TimeoutError")],
    ["a fault the server has reported", Object.assign(new Error("An error occurred"), { digest: "123" })],
  ])("should leave out %s", async (_name, error) => {
    reportBrowserError(error);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it("should not throw when Sentry does", async () => {
    send.mockImplementationOnce(() => {
      throw new Error("sentry is broken");
    });
    expect(() => reportBrowserError(new Error("made up"))).not.toThrow();
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("startBrowserReporting", () => {
  it("should report errors and refusals nothing caught, and not a picture that did not load", async () => {
    startBrowserReporting();
    const error = new Error("nobody caught this");
    const refusal = new Error("nobody waited for this");

    window.dispatchEvent(new ErrorEvent("error", { error, message: error.message }));
    window.dispatchEvent(new ErrorEvent("error"));
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: refusal }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));

    expect(send).toHaveBeenCalledWith(error, false);
    expect(send).toHaveBeenCalledWith(refusal, false);
  });
});
