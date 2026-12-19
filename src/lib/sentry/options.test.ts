import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it, vi } from "vitest";

vi.mock("./settings", () => ({
  getSentrySettings: () => ({ enabled: true, dsn: "https://abc123@127.0.0.1:9/1", environment: "test", release: "r1" }),
}));

import { sentryOptions } from "./options";

describe("sentryOptions", () => {
  it("should switch off every kind of collecting, and trace and replay nothing", () => {
    const options = sentryOptions() as Record<string, unknown>;
    expect(options.dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
    });
    for (const name of ["tracesSampleRate", "replaysSessionSampleRate", "replaysOnErrorSampleRate", "sendDefaultPii", "tunnel"]) {
      expect(options[name], name).toBeUndefined();
    }
    expect(options).toMatchObject({ dsn: "https://abc123@127.0.0.1:9/1", environment: "test", release: "r1" });
  });

  it("should scrub every event, then send the same fault once", () => {
    const { beforeSend } = sentryOptions();
    const event = (): ErrorEvent => ({ type: undefined, message: "failed for a@b.test", exception: { values: [{ type: "Error", value: "boom" }] } });
    expect(beforeSend(event())?.message).toBe("failed for [email]");
    expect(beforeSend(event())).toBeNull();
  });
});
