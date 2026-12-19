import { afterEach, describe, expect, it, vi } from "vitest";
import { getSentrySettings, isSentryDsn, readSentryLabels } from "./settings";

const DSN = "https://abc123@127.0.0.1:9/1";

afterEach(() => vi.unstubAllEnvs());

describe("getSentrySettings", () => {
  it("should be on only with a well-formed DSN in a production build", () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    vi.stubEnv("NODE_ENV", "production");
    expect(getSentrySettings()).toMatchObject({ enabled: true, dsn: DSN, environment: "local" });
  });

  it.each(["development", "test"])("should be off with a DSN in a %s build", (mode) => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);
    vi.stubEnv("NODE_ENV", mode);
    expect(getSentrySettings().enabled).toBe(false);
  });

  it.each(["", "not a url", "http://abc123@host/1", "https://host/1", "https://a:b@host/1", "https://abc123@host/x", "https://abc123@host"])(
    "should be off, and not throw, for %j in production",
    (value) => {
      vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", value);
      vi.stubEnv("NODE_ENV", "production");
      expect(getSentrySettings()).toMatchObject({ enabled: false, dsn: undefined });
    },
  );

  it("should read the labels the build put in", () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT", "production");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_RELEASE", "abc");
    expect(getSentrySettings()).toMatchObject({ environment: "production", release: "abc" });
  });
});

describe("isSentryDsn", () => {
  it("should accept the usual form", () => expect(isSentryDsn("https://key@o1.ingest.sentry.io/123")).toBe(true));
});

describe("readSentryLabels", () => {
  it("should name the deploy, and fall back to local with no release", () => {
    expect(readSentryLabels({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: "abc" })).toEqual({
      NEXT_PUBLIC_SENTRY_ENVIRONMENT: "preview",
      NEXT_PUBLIC_SENTRY_RELEASE: "abc",
    });
    expect(readSentryLabels({})).toEqual({ NEXT_PUBLIC_SENTRY_ENVIRONMENT: "local", NEXT_PUBLIC_SENTRY_RELEASE: "" });
  });
});
