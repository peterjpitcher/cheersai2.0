import { beforeEach, describe, expect, it, vi } from "vitest";

const { settings, startServerReporting, captureRequestError } = vi.hoisted(() => ({
  settings: { enabled: true },
  startServerReporting: vi.fn(),
  captureRequestError: vi.fn(),
}));
vi.mock("./lib/sentry/settings", () => ({ getSentrySettings: () => settings }));
vi.mock("./lib/sentry/server", () => ({ startServerReporting, captureRequestError }));

import { onRequestError, register } from "./instrumentation";

const thrown = [
  new Error("made up"),
  { path: "/planner", method: "GET", headers: {} },
  { routerKind: "App Router", routePath: "/planner", routeType: "render", renderSource: "react-server-components", revalidateReason: undefined },
] as const satisfies Parameters<typeof onRequestError>;

beforeEach(() => {
  vi.resetAllMocks();
  settings.enabled = true;
});

describe("the server's start", () => {
  it("should start Sentry and pass on a thrown error when there is a DSN", async () => {
    await register();
    await onRequestError(...thrown);
    expect(startServerReporting).toHaveBeenCalledOnce();
    expect(captureRequestError).toHaveBeenCalledExactlyOnceWith(...thrown);
  });

  it("should do neither without one", async () => {
    settings.enabled = false;
    await register();
    await onRequestError(...thrown);
    expect(startServerReporting).not.toHaveBeenCalled();
    expect(captureRequestError).not.toHaveBeenCalled();
  });

  it("should still start the app when Sentry cannot", async () => {
    startServerReporting.mockImplementation(() => {
      throw new Error("sentry is broken");
    });
    captureRequestError.mockImplementation(() => {
      throw new Error("sentry is broken");
    });
    await expect(register()).resolves.toBeUndefined();
    await expect(onRequestError(...thrown)).resolves.toBeUndefined();
  });
});
