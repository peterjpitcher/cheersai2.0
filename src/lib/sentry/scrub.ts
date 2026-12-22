// What may leave CheersAI for Sentry. Every event passes scrubEvent first, in the browser and on the
// server. Pure, so each rule is tested on its own (scrub.test.ts).
//
// What is secret here: OAuth codes and state, Meta, Facebook and Instagram access tokens, the
// token and token_hash of a Supabase magic link, JWTs, Stripe, OpenAI, Supabase, Resend and booking
// conversion keys, and the signature on a signed address. Free text cannot be proved clean, so this is a
// net under the logger's own rules, not leave to log such things. Every address that carries a secret in
// this app carries it in the query string (/auth/confirm, /auth/callback, /api/oauth/.../callback), and
// the query string of any address is removed whole.
import type { Breadcrumb, ErrorEvent } from "@sentry/nextjs";

const REDACTED = "[redacted]";

// Postgres quotes the row it refused: Key (name)=(value), Failing row contains (...), and invalid input
// syntax for type uuid: "the value". A refused post, brief or conversion row would be quoted whole.
const DB_KEY_VALUE = /\bKey \([^)]*\)=\([^)]*\)/g;
// [\s\S], not ., so that a post with line breaks is removed whole.
const DB_FAILING_ROW = /\bFailing row contains \([\s\S]*\)/g;
const DB_BAD_INPUT = /(\binvalid input (?:syntax|value) for [^:"\n]*: )"[^"]*"/g;
// JSON.parse quotes the start of the text it could not read: Unexpected token 'a', "text..." is not valid JSON.
// Newer Node cuts a long text short: "text"... is not valid JSON.
const JSON_SNIPPET = /(\bUnexpected token [^,\n]*, )"[^"]*"((?:\.\.\.)? is not valid JSON)/g;
// An internet address, such as a visitor's recorded by the booking conversions ingest.
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g;
const IPV6 = /(?<![\w:])(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}(?![\w:])/gi; // five groups or more, so a time such as 12:30:45 is kept

// The query string and fragment of any address: nothing in one is needed to find a fault.
const ADDRESS_QUERY = /((?:https?:\/\/[^\s"'<>?#]+|\/[\w\-/.[\]:]+))[?#][^\s"'<>)]*/gi;
// postgres://user:password@host, and the same in any other address.
const ADDRESS_LOGIN = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
// code=..., state=... and the like left in text with no address round them. Only these exact names, so
// that error_code=190 is kept.
const SECRET_PAIR =
  /(?<![A-Za-z0-9_])((?:oauth_|auth_|access_|refresh_|id_|client_|app_)?(?:code|state|token|token_hash|secret|signature|password)|sig|api_?key|apikey|x-amz-signature)=[^&\s"'<>]+/gi;
const BEARER = /\bBearer\s+[\w.~+/=-]+/gi;
const JWT = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g;
// Meta and Facebook user, page and app tokens (EAA...), Instagram tokens (IG...).
const META_TOKEN = /(?<![\w-])(?:EAA|IG)[A-Za-z0-9_-]{16,}/g;
const STRIPE_KEY = /(?<![\w-])(?:[sprc]k|whsec)_(?:live_|test_)?[A-Za-z0-9]{8,}/g;
const STRIPE_CLIENT_SECRET = /(?<![\w-])(?:pi|seti|cs)_[A-Za-z0-9_]+?_secret_[A-Za-z0-9_]+/g;
const OPENAI_KEY = /(?<![\w-])sk-[A-Za-z0-9_-]{16,}/g;
const SUPABASE_KEY = /(?<![\w-])(?:sbp_[A-Za-z0-9]{16,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{10,})/g;
const RESEND_KEY = /(?<![\w-])re_[A-Za-z0-9_]{16,}/g;
// The per-brand secret for the booking conversions ingest.
const CONVERSION_KEY = /(?<![\w-])bce_[A-Za-z0-9_-]{16,}/g;
const EMAIL = /[\w.%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const UK_PHONE = /(?<![\w.+-])(?:(?:\+|00)44[\s-]?\(?0?\)?|0)(?:[\s-]?\d){9,10}(?![\w-])/g;
const WORLD_PHONE = /(?<![\w.+-])\+\d(?:[\s-]?\d){7,14}(?![\w-])/g;
const CARD_NUMBER = /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-])/g;
// Any other token, signature or hash. A uuid is 36 characters, so ids are kept.
const LONG_SECRET = /(?<![\w-])[A-Za-z0-9_-]{40,}(?![\w-])/g;

const SECRET_KEY =
  /(^|[_\-.])(name|email|phone|mobile|password|passwd|secret|token|authorization|cookies?|api[_-]?key|signature|hash|card|address|postcode|body|jwt|bearer|credentials?|details|hint|prompt|instructions|brief|caption|description|bio|notes?|comments?|allerg\w*|dietary|diet|medical|health|special[_-]?requests?|ip|ip[_-]?address|client[_-]?ip(?:[_-]?address)?)([_\-.]|$)|(name|email|phone|token|secret|password|key|hash|cookie|signature|jwt|details|prompt|caption|description|notes|comments|instructions|ipAddress)$|(oauth|auth)[_-]?(code|state)$/i;
const MOST_DEPTH = 6;

/** Free text with every address query, token, key, number and contact detail taken out. */
export function scrubText(text: string): string {
  return text
    .replace(DB_FAILING_ROW, "Failing row contains ([redacted])")
    .replace(JSON_SNIPPET, `$1"${REDACTED}"$2`)
    .replace(DB_KEY_VALUE, "Key ([redacted])")
    .replace(DB_BAD_INPUT, `$1"${REDACTED}"`)
    .replace(ADDRESS_LOGIN, `$1${REDACTED}@`)
    .replace(ADDRESS_QUERY, "$1")
    .replace(SECRET_PAIR, `$1=${REDACTED}`)
    .replace(BEARER, `Bearer ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(META_TOKEN, REDACTED)
    .replace(STRIPE_CLIENT_SECRET, REDACTED)
    .replace(STRIPE_KEY, REDACTED)
    .replace(OPENAI_KEY, REDACTED)
    .replace(SUPABASE_KEY, REDACTED)
    .replace(RESEND_KEY, REDACTED)
    .replace(CONVERSION_KEY, REDACTED)
    .replace(EMAIL, "[email]")
    .replace(UK_PHONE, "[phone]")
    .replace(WORLD_PHONE, "[phone]")
    .replace(IPV4, "[ip]")
    .replace(IPV6, "[ip]")
    .replace(CARD_NUMBER, "[number]")
    .replace(LONG_SECRET, REDACTED);
}

// Sentry's own context fields whose names end in "name" and say what is running, not who.
const PLAIN_NAMES = new Set(["name", "kernel_name", "server_name"]);

function scrubValue(value: unknown, depth: number, key = ""): unknown {
  if (value === null || value === undefined) return value;
  if (SECRET_KEY.test(key) && !PLAIN_NAMES.has(key)) return REDACTED;
  if (typeof value === "string") return scrubText(value);
  if (typeof value !== "object") return value;
  if (depth >= MOST_DEPTH) return "[too deep]";
  if (Array.isArray(value)) return value.map((each) => scrubValue(each, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([name, each]) => [name, scrubValue(each, depth + 1, name)]),
  );
}

/** Anything a caller may hand to Sentry as extra data: nothing in it is trusted. */
export function scrubRecord<T extends object>(record: T): T {
  return scrubValue(record, 0) as T;
}

const KEPT_BREADCRUMBS = new Set(["navigation", "fetch", "xhr", "http"]);
const KEPT_BREADCRUMB_DATA = ["method", "status_code", "url", "from", "to"];

/** Only where the browser or server went, never what was pressed or typed. Console lines go too. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (!KEPT_BREADCRUMBS.has(breadcrumb.category ?? "")) return null;
  const { category, type, level, timestamp, data } = breadcrumb;
  const kept = Object.entries(data ?? {}).filter(([name]) => KEPT_BREADCRUMB_DATA.includes(name));
  return { category, type, level, timestamp, data: scrubRecord(Object.fromEntries(kept)) };
}

/** The event as it may be sent. The event given is not changed. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const next: ErrorEvent = { ...event };

  if (next.request) {
    // The address and the kind of browser. Never a cookie, a body, a query or any other header.
    const agent = Object.entries(next.request.headers ?? {}).find(([name]) => name.toLowerCase() === "user-agent");
    next.request = {
      ...(next.request.method ? { method: next.request.method } : {}),
      ...(next.request.url ? { url: scrubText(next.request.url) } : {}),
      ...(agent ? { headers: { "User-Agent": agent[1] } } : {}),
    };
  }
  if (next.message) next.message = scrubText(next.message);
  if (next.logentry) next.logentry = { message: scrubText(next.logentry.message ?? "") };
  if (next.transaction) next.transaction = scrubText(next.transaction);
  if (next.exception?.values) {
    next.exception = {
      values: next.exception.values.map((value) => ({
        ...value,
        ...(value.value ? { value: scrubText(value.value) } : {}),
        ...(value.stacktrace?.frames
          ? {
              stacktrace: {
                ...value.stacktrace,
                frames: value.stacktrace.frames.map((frame) => ({
                  ...frame,
                  vars: undefined,
                  ...(frame.filename ? { filename: scrubText(frame.filename) } : {}),
                  ...(frame.abs_path ? { abs_path: scrubText(frame.abs_path) } : {}),
                })),
              },
            }
          : {}),
      })),
    };
  }
  if (next.breadcrumbs) {
    next.breadcrumbs = next.breadcrumbs.map(scrubBreadcrumb).filter((each) => each !== null);
  }
  if (next.extra) next.extra = scrubRecord(next.extra);
  if (next.contexts) next.contexts = scrubRecord(next.contexts);
  if (next.tags) next.tags = scrubRecord(next.tags);
  // Ids only: no name, and no internet address.
  if (next.user) next.user = next.user.id ? { id: String(next.user.id) } : undefined;
  return next;
}
