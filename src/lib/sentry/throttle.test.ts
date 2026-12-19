import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import { createThrottle } from "./throttle";

const fault = (value: string, route = "/api/cron/publish-scheduler"): ErrorEvent => ({
  type: undefined,
  exception: { values: [{ type: "Error", value }] },
  tags: { route },
});

describe("createThrottle", () => {
  it("should send the same fault once in five minutes, and again after", () => {
    let at = 0;
    const maySend = createThrottle(() => at);

    expect(maySend(fault("connect ECONNREFUSED"))).toBe(true);
    at = 299_999;
    expect(maySend(fault("connect ECONNREFUSED"))).toBe(false);
    at = 300_000;
    expect(maySend(fault("connect ECONNREFUSED"))).toBe(true);
  });

  it("should send another fault, and the same fault somewhere else, at once", () => {
    const maySend = createThrottle(() => 0);

    expect(maySend(fault("a"))).toBe(true);
    expect(maySend(fault("b"))).toBe(true);
    expect(maySend(fault("a", "/api/cron/notify-failures"))).toBe(true);
  });

  it("should remember only so many", () => {
    const maySend = createThrottle(() => 0);
    for (let each = 0; each <= 200; each += 1) maySend(fault(`fault ${each}`));

    expect(maySend(fault("fault 0"))).toBe(true);
    expect(maySend(fault("fault 200"))).toBe(false);
  });
});
