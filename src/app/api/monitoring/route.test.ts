import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DSN = "https://abc123@sentry.example.invalid/1";
const settings = vi.hoisted(() => ({ enabled: true, dsn: undefined as string | undefined }));
vi.mock("@/lib/sentry/settings", () => ({ getSentrySettings: () => settings }));

import { POST } from "./route";

const outside = vi.fn<typeof fetch>();
let caller = 0;

function report(body: string, headers: Record<string, string> = {}): Promise<Response> {
  caller += 1;
  return POST(
    new Request("https://cheers.example.invalid/api/monitoring", {
      method: "POST",
      body,
      headers: { cookie: "sb-session=made-up", referer: "https://cheers.example.invalid/planner", "x-forwarded-for": `198.51.100.${caller}`, ...headers },
    }),
  );
}
const envelope = (dsn: string) => `${JSON.stringify({ dsn })}\n{"type":"event"}\n{"message":"made up"}`;

beforeEach(() => {
  settings.enabled = true;
  settings.dsn = DSN;
  outside.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", outside);
});
afterEach(() => {
  outside.mockReset();
  vi.unstubAllGlobals();
});

describe("POST /api/monitoring", () => {
  it("should pass a report to our own Sentry project, with no cookie or address of the caller", async () => {
    expect((await report(envelope(DSN))).status).toBe(200);

    const [address, sent] = outside.mock.calls[0] ?? [];
    expect(String(address)).toContain("https://sentry.example.invalid/api/1/envelope/");
    const headers = JSON.stringify([...new Headers(sent?.headers)]);
    for (const part of ["sb-session", "198.51.100", "/planner"]) expect(headers).not.toContain(part);
    expect(await new Response(sent?.body as BodyInit).text()).toBe(envelope(DSN));
  });

  it("should refuse a report for another project, and one that is no report", async () => {
    expect((await report(envelope("https://abc123@other.example.invalid/2"))).status).toBe(403);
    expect((await report("not a report")).status).toBe(400);
    expect((await report("")).status).toBe(400);
    expect(outside).not.toHaveBeenCalled();
  });

  it("should answer 204 and send nothing while error reporting is off", async () => {
    settings.enabled = false;
    expect((await report(envelope(DSN))).status).toBe(204);
    expect(outside).not.toHaveBeenCalled();
  });

  it("should refuse a report that is too large, whatever length it claims", async () => {
    expect((await report(`${envelope(DSN)}${"x".repeat(200_000)}`)).status).toBe(413);
    expect((await report(envelope(DSN), { "content-length": "900000" })).status).toBe(413);
    expect(outside).not.toHaveBeenCalled();
  });

  it("should refuse the 61st report in a minute from one address", async () => {
    const one = { "x-forwarded-for": "203.0.113.9" };
    for (let each = 0; each < 60; each += 1) expect((await report(envelope(DSN), one)).status).toBe(200);
    const refused = await report(envelope(DSN), one);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
  });

  it("should answer plainly when Sentry cannot be reached", async () => {
    outside.mockRejectedValue(new Error("no route to host"));
    expect((await report(envelope(DSN))).status).toBe(502);
  });
});
