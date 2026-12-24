const isServerRuntime = typeof window === "undefined";
const TOKEN_VAULT_KEY_PATTERN = /^[0-9a-f]{64}$/i;
/**
 * Cloudflare's published Turnstile test keys (a digit, "x", zeros, two letters),
 * e.g. site key 1x00000000000000000000AA and secret 1x0000000000000000000000000000000AA.
 * They pass or fail every check on purpose, so they belong in Preview and local
 * development only, never in Production.
 */
export const TURNSTILE_TEST_KEY_PATTERN = /^\dx0{20,}[A-Z]{2}$/;

function readOptionalEnv(key: string, fallback = ""): string {
  return process.env[key] ?? fallback;
}

function resolveSupabaseUrl(): string {
  const publicUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (publicUrl && publicUrl.length) {
    return publicUrl;
  }

  if (isServerRuntime) {
    const serverUrl = process.env.SUPABASE_URL;
    if (serverUrl && serverUrl.length) {
      return serverUrl;
    }
  }

  throw new Error("Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL");
}

function resolveSupabaseAnonKey(): string {
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (anonKey && anonKey.length) {
    return anonKey;
  }

  if (isServerRuntime) {
    const serverKey = process.env.SUPABASE_ANON_KEY;
    if (serverKey && serverKey.length) {
      return serverKey;
    }
  }

  throw new Error("Missing required environment variable: NEXT_PUBLIC_SUPABASE_ANON_KEY");
}

const DEFAULT_META_GRAPH_VERSION = (() => {
  const explicit = process.env.META_GRAPH_VERSION;
  if (explicit && explicit.length) {
    return explicit;
  }

  const publicVersion = process.env.NEXT_PUBLIC_META_GRAPH_VERSION;
  if (publicVersion && publicVersion.length) {
    return publicVersion;
  }

  return "v24.0";
})();

const serverEnv = {
  ALERTS_SECRET: readOptionalEnv("ALERTS_SECRET"),
  CRON_SECRET: readOptionalEnv("CRON_SECRET"),
  FACEBOOK_APP_SECRET: readOptionalEnv("FACEBOOK_APP_SECRET"),
  // Google posting (tasks/SPEC-gbp-posting-reintroduction.md): the OAuth client
  // of Cloud project cheersai-469418. Optional at build time: when either is
  // missing the Google card says "Google posting is not set up" and the connect
  // action refuses. Only brands with the googlePosts switch ever reach them.
  GOOGLE_MY_BUSINESS_CLIENT_ID: readOptionalEnv("GOOGLE_MY_BUSINESS_CLIENT_ID"),
  GOOGLE_MY_BUSINESS_CLIENT_SECRET: readOptionalEnv("GOOGLE_MY_BUSINESS_CLIENT_SECRET"),
  // The LinkedIn company page connection. Optional: the card says it is not set up without them.
  LINKEDIN_CLIENT_ID: readOptionalEnv("LINKEDIN_CLIENT_ID"),
  LINKEDIN_CLIENT_SECRET: readOptionalEnv("LINKEDIN_CLIENT_SECRET"),
  // The Pinterest connection, optional in the same way. The base URL is only for
  // using Pinterest's sandbox host while the app has Trial access.
  PINTEREST_CLIENT_ID: readOptionalEnv("PINTEREST_CLIENT_ID"),
  PINTEREST_CLIENT_SECRET: readOptionalEnv("PINTEREST_CLIENT_SECRET"),
  PINTEREST_API_BASE_URL: readOptionalEnv("PINTEREST_API_BASE_URL"),
  INSTAGRAM_APP_ID: readOptionalEnv("INSTAGRAM_APP_ID"),
  INSTAGRAM_APP_SECRET: readOptionalEnv("INSTAGRAM_APP_SECRET"),
  INSTAGRAM_VERIFY_TOKEN: readOptionalEnv("INSTAGRAM_VERIFY_TOKEN"),
  OPENAI_API_KEY: readOptionalEnv("OPENAI_API_KEY"),
  RESEND_API_KEY: readOptionalEnv("RESEND_API_KEY"),
  RESEND_FROM: readOptionalEnv("RESEND_FROM"),
  // Where operator alerts go (e.g. a brand with repeated publish failures).
  // Operator-only: never shown to or suppressed by a customer.
  OPERATOR_ALERT_EMAIL: readOptionalEnv("OPERATOR_ALERT_EMAIL"),
  SUPABASE_SERVICE_ROLE_KEY: readOptionalEnv("SUPABASE_SERVICE_ROLE_KEY"),
  META_GRAPH_VERSION: readOptionalEnv("META_GRAPH_VERSION", DEFAULT_META_GRAPH_VERSION),
  ENABLE_CONNECTION_DIAGNOSTICS: process.env.ENABLE_CONNECTION_DIAGNOSTICS ?? undefined,
  // Phase 3 food optimisation (per-ad-set CBO spend caps). Server-only, default off so the
  // publish path is byte-for-byte unchanged until explicitly enabled per environment.
  FOOD_OPTIMISATION_ENABLED: readOptionalEnv("FOOD_OPTIMISATION_ENABLED"),
  // Phase 3 weekly food-window materialisation (PR10). Server-only, default off. Gates the
  // materialisation cron's *writes*: when off the cron is a pure no-op (no QStash dispatch,
  // no Meta calls). Flip on per-environment once a few dry-run summaries have been reviewed.
  FOOD_AUTO_MATERIALISE_ENABLED: readOptionalEnv("FOOD_AUTO_MATERIALISE_ENABLED"),
  // Booking-conversion ingest (the-anchor.pub → /api/booking-conversions). Optional:
  // the endpoint 500s with a clear message when unset rather than failing the build.
  BOOKING_CONVERSION_INGEST_SECRET: readOptionalEnv("BOOKING_CONVERSION_INGEST_SECRET"),
  BOOKING_CONVERSION_ACCOUNT_ID: readOptionalEnv("BOOKING_CONVERSION_ACCOUNT_ID"),
  // Event-artwork import: the exact origins the server may download artwork from.
  // Comma-separated, scheme and host (and port, if not the default). It is
  // deliberately server-owned rather than learned from the management API's
  // response, which would make the check circular: the point is to bound where
  // this server can be made to send a request, and the URLs come from another
  // system. Defaults to the Anchor management app's storage origin.
  MANAGEMENT_ARTWORK_ORIGINS: readOptionalEnv(
    "MANAGEMENT_ARTWORK_ORIGINS",
    "https://tfcasgxopxegwrabvwat.supabase.co",
  ),
  // Extra origins the management app connection may use, comma-separated https
  // origins. Optional: the default origin is always allowed in code
  // (src/lib/management-app/base-url.ts).
  MANAGEMENT_APP_ALLOWED_ORIGINS: readOptionalEnv("MANAGEMENT_APP_ALLOWED_ORIGINS"),
  // Stripe billing (spec §4.3). Server-only and optional at build time so a
  // deploy without them still builds; billing actions then answer "Billing is
  // not set up yet" and the webhook returns 503 (never a silent success).
  // Price ids map to plans only in src/lib/billing/plans.ts. Test and live
  // mode use different keys and price ids: keep each environment consistent.
  STRIPE_SECRET_KEY: readOptionalEnv("STRIPE_SECRET_KEY"),
  STRIPE_WEBHOOK_SECRET: readOptionalEnv("STRIPE_WEBHOOK_SECRET"),
  STRIPE_PRICE_STARTER_MONTHLY: readOptionalEnv("STRIPE_PRICE_STARTER_MONTHLY"),
  STRIPE_PRICE_STARTER_ANNUAL: readOptionalEnv("STRIPE_PRICE_STARTER_ANNUAL"),
  STRIPE_PRICE_PROFESSIONAL_MONTHLY: readOptionalEnv("STRIPE_PRICE_PROFESSIONAL_MONTHLY"),
  STRIPE_PRICE_PROFESSIONAL_ANNUAL: readOptionalEnv("STRIPE_PRICE_PROFESSIONAL_ANNUAL"),
  // CheersAI's own customer portal configuration. Always passed explicitly:
  // the Stripe account is shared and its default portal belongs to another app.
  STRIPE_PORTAL_CONFIGURATION_ID: readOptionalEnv("STRIPE_PORTAL_CONFIGURATION_ID"),
  // Key for the repeat free-trial check (SPEC-self-serve-signup §4.7): the
  // HMAC-SHA256 key, exactly 64 hex characters, that turns a card's Stripe
  // fingerprint into the code stored in trial_card_checks. Part of the billing
  // group: Checkout, reconcile and the webhook treat a missing or malformed key
  // as "billing not set up" (the webhook answers 503 and Stripe retries), so it
  // never breaks a build. Preview has no Stripe keys, so it needs none. Never
  // rotate it casually: a new key makes every stored code unmatchable.
  TRIAL_CARD_HASH_KEY: readOptionalEnv("TRIAL_CARD_HASH_KEY"),
  // Set by Vercel: "production", "preview" or "development". In production
  // billing only accepts a live-mode STRIPE_SECRET_KEY (src/lib/billing/stripe.ts),
  // so a test key can never write test customers into the production database.
  VERCEL_ENV: readOptionalEnv("VERCEL_ENV"),
  // Cloudflare Turnstile secret for the /signup form (spec §4.2 step 3, P9).
  // Required in production builds, Preview included: Production uses the real
  // secret for cheers.orangejelly.co.uk, Preview Cloudflare's always-pass test
  // secret (sign-up always refuses on Preview anyway). A Production build with a
  // test key fails below.
  TURNSTILE_SECRET_KEY: readOptionalEnv("TURNSTILE_SECRET_KEY"),
  // Token vault (AES-256-GCM encryption key -- 64 hex chars = 32 bytes)
  TOKEN_VAULT_KEY: readOptionalEnv("TOKEN_VAULT_KEY"),
  TOKEN_VAULT_KEY_VERSION: readOptionalEnv("TOKEN_VAULT_KEY_VERSION", "1"),
  // Axiom structured logging
  AXIOM_DATASET: readOptionalEnv("AXIOM_DATASET"),
  AXIOM_TOKEN: readOptionalEnv("AXIOM_TOKEN"),
  // Upstash QStash (background job queue)
  UPSTASH_QSTASH_TOKEN: readOptionalEnv("UPSTASH_QSTASH_TOKEN"),
  UPSTASH_QSTASH_CURRENT_SIGNING_KEY: readOptionalEnv("UPSTASH_QSTASH_CURRENT_SIGNING_KEY"),
  UPSTASH_QSTASH_NEXT_SIGNING_KEY: readOptionalEnv("UPSTASH_QSTASH_NEXT_SIGNING_KEY"),
} as const;

// Next.js only embeds public environment variables referenced by their literal name.
// Dynamic process.env[key] reads are empty in the browser.
const clientEnv = {
  NEXT_PUBLIC_FACEBOOK_APP_ID: process.env.NEXT_PUBLIC_FACEBOOK_APP_ID ?? "",
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: resolveSupabaseAnonKey(),
  NEXT_PUBLIC_SUPABASE_URL: resolveSupabaseUrl(),
  NEXT_PUBLIC_META_GRAPH_VERSION: process.env.NEXT_PUBLIC_META_GRAPH_VERSION ?? DEFAULT_META_GRAPH_VERSION,
  NEXT_PUBLIC_ENABLE_FOOD_BOOKING: process.env.NEXT_PUBLIC_ENABLE_FOOD_BOOKING ?? "",
  // The public half of the Turnstile widget on /signup; pairs with TURNSTILE_SECRET_KEY.
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
} as const;

export const env = {
  server: serverEnv,
  client: clientEnv,
};

type ServerEnvKey = keyof typeof serverEnv;

type ClientEnvKey = keyof typeof clientEnv;

function validateProductionEnv() {
  if (!isServerRuntime) return;
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.SKIP_ENV_VALIDATION === "1") return;

  const requiredServerKeys: ServerEnvKey[] = [
    "CRON_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY",
    "FACEBOOK_APP_SECRET",
    "TOKEN_VAULT_KEY",
    "RESEND_API_KEY",
    "RESEND_FROM",
    "OPERATOR_ALERT_EMAIL",
    "OPENAI_API_KEY",
    "TURNSTILE_SECRET_KEY",
  ];

  const missing: string[] = requiredServerKeys.filter((key) => !serverEnv[key]);
  if (!clientEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY) {
    missing.push("NEXT_PUBLIC_TURNSTILE_SITE_KEY");
  }
  if (missing.length) {
    throw new Error(`Missing required production environment variables: ${missing.join(", ")}`);
  }

  if (!TOKEN_VAULT_KEY_PATTERN.test(serverEnv.TOKEN_VAULT_KEY)) {
    throw new Error("TOKEN_VAULT_KEY must be exactly 64 hex characters in production");
  }

  // A test key in Production would let every sign-up past the bot check.
  // VERCEL_ENV is set by Vercel at build and run time; Preview keeps test keys.
  if (
    process.env.VERCEL_ENV === "production" &&
    (TURNSTILE_TEST_KEY_PATTERN.test(serverEnv.TURNSTILE_SECRET_KEY) ||
      TURNSTILE_TEST_KEY_PATTERN.test(clientEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY))
  ) {
    throw new Error("Cloudflare's Turnstile test keys cannot be used in Production: set the real site key and secret");
  }

  // One backslash per dot: in a regex literal `\\.` means a literal backslash
  // then any character, which let http://127.0.0.1 through.
  const siteUrl = clientEnv.NEXT_PUBLIC_SITE_URL;
  if (!siteUrl || /localhost|127\.0\.0\.1/.test(siteUrl)) {
    throw new Error("NEXT_PUBLIC_SITE_URL must be set to the deployed domain in production");
  }
}

validateProductionEnv();

export function requireServerEnv(key: ServerEnvKey): string {
  const value = serverEnv[key];
  if (!value) {
    throw new Error(`Missing required server environment variable: ${key}`);
  }
  return value;
}

export function isServerEnvConfigured(key: ServerEnvKey): boolean {
  return Boolean(serverEnv[key]);
}

export function requireClientEnv(key: ClientEnvKey): string {
  const value = clientEnv[key];
  if (!value) {
    throw new Error(`Missing required client environment variable: ${key}`);
  }
  return value;
}

export const featureFlags = {
  connectionDiagnostics: (() => {
    const flag = serverEnv.ENABLE_CONNECTION_DIAGNOSTICS ?? process.env.ENABLE_CONNECTION_DIAGNOSTICS;
    if (!flag) return false;
    return flag === "1" || flag.toLowerCase() === "true";
  })(),
  /** D-12: Feature flag for media_attachments junction table migration. */
  mediaAttachmentsTable: (() => {
    const flag = process.env.ENABLE_MEDIA_ATTACHMENTS_TABLE;
    if (!flag) return false;
    return flag.toLowerCase() === "true";
  })(),
  /** Food booking paid campaign type. Ships dark; enabled per-environment. */
  foodBooking: (() => {
    const flag = clientEnv.NEXT_PUBLIC_ENABLE_FOOD_BOOKING;
    if (!flag) return false;
    return flag === "true" || flag === "1";
  })(),
  /**
   * Phase 3 food optimisation: applies per-ad-set CBO spend caps (min/max budget) at publish.
   * Server-only and default off — when off, the food publish path is unchanged.
   */
  foodOptimisation: (() => {
    const flag = serverEnv.FOOD_OPTIMISATION_ENABLED;
    if (!flag) return false;
    return flag === "true" || flag === "1";
  })(),
  /**
   * Phase 3 weekly food-window materialisation (PR10): gates the materialisation cron's writes.
   * Server-only and default off — when off, the cron is a pure no-op (no dispatch, no Meta).
   */
  foodAutoMaterialise: (() => {
    const flag = serverEnv.FOOD_AUTO_MATERIALISE_ENABLED;
    if (!flag) return false;
    return flag === "true" || flag === "1";
  })(),
};
