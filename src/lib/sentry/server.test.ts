// The real Sentry package, with what it would send caught on the way out.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const fetched = vi.hoisted(() => [] as string[]);
vi.mock("./settings", () => ({
  getSentrySettings: () => ({
    enabled: true,
    dsn: "https://abc123@127.0.0.1:9/1",
    environment: "test",
    release: "made-up-commit",
  }),
}));

import * as Sentry from "@sentry/nextjs";
import { log } from "../logging";
import { setErrorReporter } from "./reporter";
import type { ErrorEvent } from "@sentry/nextjs";
import { captureRequestError, isNodeLoaderNotice, startServerReporting } from "./server";

const TOKEN = "Zk3fixtureTokenThatIsFortyThreeCharacters-_";
// Sentry sends a few lines of source beside each stack frame, which would include this file, so the
// fixtures are built here and the lines that use them name only the constants.
const EMAIL = ["a.guest", "example.test"].join("@");
const CALLBACK = ["/api/oauth/facebook/callback?code", "abc&state", "def"].join("=");

beforeAll(() => {
  // The logger writes its line to the console: keep the test output clean, and keep what was written.
  for (const method of ["error", "warn", "log"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
  startServerReporting();
  Sentry.getClient()?.on("beforeEnvelope", (envelope) => void fetched.push(JSON.stringify(envelope)));
});
beforeEach(() => {
  fetched.length = 0;
});
afterAll(async () => {
  setErrorReporter(undefined);
  await Sentry.close(100);
  vi.restoreAllMocks();
});

async function sent(): Promise<string> {
  await vi.waitFor(() => expect(fetched.length).toBeGreaterThan(0));
  return fetched.join("\n");
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("startServerReporting", () => {
  it("should not watch requests, queries or timings, and should watch console errors", () => {
    const client = Sentry.getClient();
    for (const name of ["Http", "NodeFetch", "Console", "Postgres", "PostgresJs"]) {
      expect(client?.getIntegrationByName(name), name).toBeUndefined();
    }
    expect(client?.getIntegrationByName("LinkedErrors")).toBeDefined();
    expect(client?.getIntegrationByName("CaptureConsole")).toBeDefined();
    expect(client?.getIntegrationByName("LocalVariables")).toBeUndefined();
    expect(client?.getOptions().dataCollection).toMatchObject({ cookies: false, httpBodies: [], stackFrameVariables: false, userInfo: false });
    expect(client?.getOptions().tracesSampleRate).toBeUndefined();
  });

  it("should send a logged error once, with its correlation id, and scrub its metadata", async () => {
    log.error("A publish failed", new Error(`made-up fault for ${EMAIL}`), {
      provider: "facebook",
      accessToken: TOKEN,
      note: `retry with ${TOKEN}`,
      callback: CALLBACK,
    });

    const event = await sent();
    await settle();
    for (const part of ["made-up fault", "A publish failed", '"correlationId"', "made-up-commit", '"provider":"facebook"']) {
      expect(event).toContain(part);
    }
    for (const secret of [TOKEN, EMAIL, "code=abc", "state=def"]) expect(event).not.toContain(secret);
    // The logger's own console line is not reported a second time.
    expect(fetched.filter((envelope) => envelope.includes("made-up fault")).length).toBe(1);
  });

  it("should send a direct console.error, scrubbed, but not a line our logger wrote", async () => {
    console.error(`[facebook-ads-callback] state lookup failed for ${EMAIL}`, { token: TOKEN, detail: `x ${TOKEN}` });

    const event = await sent();
    expect(event).toContain("state lookup failed");
    for (const secret of [TOKEN, EMAIL]) expect(event).not.toContain(secret);

    fetched.length = 0;
    console.error(JSON.stringify({ level: "error", message: "only the logger's line" }));
    await settle();
    expect(fetched.join("")).not.toContain("only the logger");
  });

  it("should send a thrown page error with no secret in its address", async () => {
    captureRequestError(
      new Error("page fault"),
      { path: `/auth/confirm?token_hash=${TOKEN}`, method: "GET", headers: { cookie: TOKEN, "next-url": `/auth/confirm?token_hash=${TOKEN}` } },
      { routerKind: "App Router", routePath: "/auth/confirm", routeType: "render" },
    );

    const event = await sent();
    expect(event).toContain("page fault");
    expect(event).toContain("/auth/confirm");
    expect(event).not.toContain(TOKEN);
  });
});

// Node's words on a cold start, as Vercel logs them, and another of its warnings.
const NOTICE = [
  "(node:8) ExperimentalWarning: vm.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature and might change at any time",
  "(Use `node --trace-warnings ...` to show where the warning was created)",
].join("\n");
const OTHER_NOTICE = "(node:8) ExperimentalWarning: Type Stripping is an experimental feature";
const CONSOLE_CAPTURE = "auto.core.capture_console";
const EVENT_ITEM = '"type":"event"';

function nodeEvent(text: string, mechanism: string, where: "message" | "exception"): ErrorEvent {
  return {
    type: undefined,
    platform: "node",
    message: where === "message" ? text : undefined,
    exception: {
      values: [
        {
          value: where === "exception" ? text : undefined,
          mechanism: { type: mechanism, handled: true },
        },
      ],
    },
  };
}

describe("Node's start-up loader notice", () => {
  it("should drop the notice from console capture, in the message", () => {
    expect(isNodeLoaderNotice(nodeEvent(NOTICE, CONSOLE_CAPTURE, "message"))).toBe(true);
  });

  it("should drop the notice from console capture, in the exception value", () => {
    expect(isNodeLoaderNotice(nodeEvent(NOTICE, CONSOLE_CAPTURE, "exception"))).toBe(true);
  });

  it("should keep another ExperimentalWarning", () => {
    expect(isNodeLoaderNotice(nodeEvent(OTHER_NOTICE, CONSOLE_CAPTURE, "message"))).toBe(false);
    expect(isNodeLoaderNotice(nodeEvent(OTHER_NOTICE, CONSOLE_CAPTURE, "exception"))).toBe(false);
  });

  it("should keep the same words when console capture did not report them", () => {
    expect(isNodeLoaderNotice(nodeEvent(NOTICE, "generic", "message"))).toBe(false);
    expect(isNodeLoaderNotice(nodeEvent(NOTICE, "generic", "exception"))).toBe(false);
  });

  it("should send nothing for the notice written with console.error, and still send another warning", async () => {
    console.error(NOTICE);
    await settle();
    // Counted by item type: Sentry also sends envelopes that count what it dropped.
    expect(fetched.filter((envelope) => envelope.includes(EVENT_ITEM))).toEqual([]);

    console.error(OTHER_NOTICE);
    await settle();
    expect(fetched.filter((envelope) => envelope.includes(EVENT_ITEM)).length).toBe(1);
  });
});
