import { describe, expect, it } from "vitest";
import { createAddressLimiter } from "./address-limiter";

describe("createAddressLimiter", () => {
  it("should refuse the call after the limit, per address, and start again after the window", () => {
    let at = 0;
    const limiter = createAddressLimiter({ limit: 2, windowMs: 1_000, clock: () => at });
    expect([limiter.allow("a"), limiter.allow("a"), limiter.allow("a")]).toEqual([true, true, false]);
    expect(limiter.allow("b")).toBe(true);
    at = 1_000;
    expect(limiter.allow("a")).toBe(true);
  });

  it("should count callers with no address together", () => {
    const limiter = createAddressLimiter({ limit: 1, windowMs: 1_000, clock: () => 0 });
    expect(limiter.allow(null)).toBe(true);
    expect(limiter.allow(null)).toBe(false);
  });

  it("should hold only so many addresses, dropping the expired and then the oldest", () => {
    let at = 0;
    const limiter = createAddressLimiter({ limit: 1, windowMs: 1_000, mostAddresses: 3, clock: () => at });
    for (const each of ["a", "b", "c"]) limiter.allow(each);
    limiter.allow("d"); // full, nothing expired: "a" is dropped, so it is let in again
    expect(limiter.allow("a")).toBe(true);
    expect(limiter.allow("c")).toBe(false);
    at = 5_000; // everything expired
    expect(limiter.allow("c")).toBe(true);
  });
});
