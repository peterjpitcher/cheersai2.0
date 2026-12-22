import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import { scrubBreadcrumb, scrubEvent, scrubText } from "./scrub";

const LONG = "Zk3fixtureTokenThatIsFortyThreeCharacters-_";
const ID = "0b9f6f0e-1111-4222-8333-444455556666";
// Built from parts so that no source file holds something that looks like a real key.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjMifQ", "c2ln"].join(".");
const event = (fields: Partial<ErrorEvent>): ErrorEvent => ({ type: undefined, ...fields });

describe("scrubText", () => {
  it.each([
    ["/auth/confirm?token_hash=abc123&type=magiclink", "/auth/confirm"],
    ["https://cheers.example.invalid/auth/callback?code=AQD123#_=_", "https://cheers.example.invalid/auth/callback"],
    ["GET /api/oauth/facebook/callback?code=AQDxyz&state=s1 failed", "GET /api/oauth/facebook/callback failed"],
    ["https://x.example.invalid/storage/v1/object/sign/a.png?token=abc&X-Amz-Signature=def", "https://x.example.invalid/storage/v1/object/sign/a.png"],
    ["bad request code=AQDxyz state=1 error_code=190", "bad request code=[redacted] state=[redacted] error_code=190"],
    ["state=abc&code=def", "state=[redacted]&code=[redacted]"],
    ["postgres://app:made-up@db.example.invalid:6543/postgres", "postgres://[redacted]@db.example.invalid:6543/postgres"],
    ["Authorization: Bearer abc.def-ghi", "Authorization: Bearer [redacted]"],
    [`session ${JWT} expired`, "session [redacted] expired"],
    ["page token EAAGm0PX4ZCpsBAKxyz1234567890abc used", "page token [redacted] used"],
    ["instagram IGQVJYabcdefghijklmnopqrstu used", "instagram [redacted] used"],
    ["stripe sk_live_abcdefgh12345678 and whsec_abcdefgh12345678", "stripe [redacted] and [redacted]"],
    ["intent pi_3Abc_secret_Xyz123 here", "intent [redacted] here"],
    ["openai sk-proj-abcdefghijklmnop1234", "openai [redacted]"],
    ["supabase sbp_0123456789abcdef0123 and sb_secret_abcdefghij12", "supabase [redacted] and [redacted]"],
    ["resend re_AbCdEfGh1234567890", "resend [redacted]"],
    ["ingest bce_abcdefgh12345678", "ingest [redacted]"],
    ["ring 07700 900123 or a.guest@example.test", "ring [phone] or [email]"],
    ["card 4242 4242 4242 4242 refused", "card [number] refused"],
    [`token ${LONG}`, "token [redacted]"],
  ])("should clean %s", (text, clean) => {
    expect(scrubText(text)).toBe(clean);
  });

  it("should keep the words and ids a fault is found by, and plain paths", () => {
    const text = `Content ${ID}: duplicate key value violates unique constraint "content_items_pkey" at /api/feed/${ID}`;
    expect(scrubText(text)).toBe(text);
    expect(scrubText("/l/the-anchor and Meta error code 190")).toBe("/l/the-anchor and Meta error code 190");
  });
});

describe("scrubBreadcrumb", () => {
  it("should drop a tap, a console line and one with no category", () => {
    expect(scrubBreadcrumb({ category: "ui.click", message: "button" })).toBeNull();
    expect(scrubBreadcrumb({ category: "console", message: "anything" })).toBeNull();
    expect(scrubBreadcrumb({ message: "no category" })).toBeNull();
  });

  it("should keep where a request went, with no query and no body", () => {
    const kept = scrubBreadcrumb({
      category: "fetch",
      message: "free text",
      data: { method: "GET", status_code: 503, url: "/api/oauth/facebook/callback?code=abc", request_body: "secret" },
    });
    expect(kept?.data).toEqual({ method: "GET", status_code: 503, url: "/api/oauth/facebook/callback" });
    expect(kept).not.toHaveProperty("message");
  });
});

describe("scrubEvent", () => {
  it("should leave no token, key, contact detail or cookie anywhere in an event", () => {
    const scrubbed = scrubEvent(
      event({
        message: `Link failed ${JWT}`,
        logentry: { message: `Link ${LONG}`, params: [LONG] },
        transaction: "GET /auth/confirm",
        request: {
          method: "GET",
          url: `https://cheers.example.invalid/auth/confirm?token_hash=${LONG}`,
          cookies: { session: LONG },
          data: { password: "hunter2" },
          query_string: "token_hash=abc",
          headers: { cookie: LONG, authorization: `Bearer ${LONG}`, "x-forwarded-for": "198.51.100.7", "user-agent": "Made-up 1.0" },
        },
        exception: {
          values: [
            {
              type: "Error",
              value: `Exchange failed for a.guest@example.test with ${JWT}`,
              stacktrace: {
                frames: [{ filename: `https://cheers.example.invalid/cb?code=${LONG}`, lineno: 3, vars: { code: "abc" } }],
              },
            },
          ],
        },
        breadcrumbs: [{ category: "ui.click", message: "Save" }],
        contexts: { nextjs: { request_path: "/auth/callback?code=abc", router_path: "/auth/callback" } },
        extra: {
          accessToken: LONG,
          apiKey: "k",
          oauthCode: "c",
          oauthState: "s",
          token_hash: "t",
          signature: "sig",
          customerName: "Fixture Guest",
          arguments: ["failed for a.guest@example.test", { password: "hunter2", note: `bearer Bearer ${LONG}` }],
          nested: { list: [{ refresh_token: "abc" }] },
        },
        tags: { correlationId: ID, route: "/auth/callback?code=abc" },
        user: { id: ID, email: "a.guest@example.test", ip_address: "198.51.100.7", username: "Fixture" },
      }),
    );

    const sent = JSON.stringify(scrubbed);
    for (const secret of [LONG, JWT, "hunter2", "198.51.100.7", "Fixture", "example.test", "abc", '"c"', '"s"']) {
      expect(sent, secret).not.toContain(secret);
    }
    expect(scrubbed.request).toEqual({
      method: "GET",
      url: "https://cheers.example.invalid/auth/confirm",
      headers: { "User-Agent": "Made-up 1.0" },
    });
    expect(scrubbed.user).toEqual({ id: ID });
    expect(scrubbed.tags).toEqual({ correlationId: ID, route: "/auth/callback" });
    expect(scrubbed.exception?.values?.[0]?.stacktrace?.frames?.[0]?.lineno).toBe(3);
  });

  it("should keep what runs, and drop a user with no id", () => {
    const scrubbed = scrubEvent(event({ contexts: { runtime: { name: "node", version: "v24" } }, user: { ip_address: "198.51.100.7" } }));
    expect(scrubbed.contexts).toEqual({ runtime: { name: "node", version: "v24" } });
    expect(scrubbed.user).toBeUndefined();
  });

  it("should not change the event it was given", () => {
    const given = event({ message: `x ${LONG}`, extra: { password: "abc" } });
    scrubEvent(given);
    expect(given).toEqual(event({ message: `x ${LONG}`, extra: { password: "abc" } }));
  });
});

// 22 December 2026: Sentry's terms forbid health details, and CheersAI holds posts, briefs and prompts.
// A refused database write quotes its row, so the row, the free-text keys and internet addresses go.
describe("free text and refused rows", () => {
  const POST = ["Gluten-free", "menu for", "our coeliac", "regulars"].join(" ");
  it.each([
    [`new row for relation "content_variants" violates check constraint "x" Failing row contains (1, ${POST}, draft)`, /Failing row contains \(\[redacted\]\)/],
    [`duplicate key value violates unique constraint "y" Key (body)=(${POST}) already exists.`, /Key \(\[redacted\]\) already exists/],
    [`invalid input syntax for type uuid: "${POST}"`, /type uuid: "\[redacted\]"/],
    [`Unexpected token 'G', "${POST}" is not valid JSON`, /Unexpected token 'G', "\[redacted\]" is not valid JSON/],
    ["insert failed for 203.0.113.42 and 2001:db8:85a3:0:0:8a2e:370:7334", /for \[ip\] and \[ip\]/],
  ])("should remove what the database or parser quoted: %#", (text, kept) => {
    const out = scrubText(text);
    expect(out).toMatch(kept);
    expect(out).not.toContain("coeliac");
  });

  it("should remove a refused row whose text runs over several lines, and a shortened JSON quote", () => {
    const out = scrubText(`violates check constraint "x" Failing row contains (1, Line one\n${POST}\nline three, draft)`);
    expect(out).not.toContain("coeliac");
    expect(out).toContain("Failing row contains ([redacted])");
    expect(scrubText(`Unexpected token 'G', "${POST}"... is not valid JSON`)).not.toContain("coeliac");
  });

  it("should keep a time of day", () => {
    expect(scrubText("timed out at 12:30:45")).toBe("timed out at 12:30:45");
  });

  it("should drop free-text and health fields by name, at any depth", () => {
    const out = scrubEvent(
      event({
        extra: {
          error: { code: "23514", message: "violates check constraint", details: `Failing row contains (${POST})`, hint: POST },
          prompt: POST,
          brief: POST,
          caption: POST,
          description: POST,
          notes: POST,
          comment: POST,
          dietary: POST,
          allergies: POST,
          medical: POST,
          special_requests: POST,
          client_ip_address: "203.0.113.42",
          meta: { postCaption: POST, itemDescription: POST, ipAddress: "203.0.113.42" },
        },
      }),
    );
    const sent = JSON.stringify(out);
    expect(sent).not.toContain("coeliac");
    expect(sent).not.toContain("203.0.113.42");
    expect(sent).toContain("23514");
    expect(sent).toContain("violates check constraint");
  });
});

