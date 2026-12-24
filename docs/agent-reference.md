# CheersAI 2.0 agent reference

Reference material moved out of `CLAUDE.md` on 2026-09-04 so the instruction file stays short. This is background, not rules: the rules are in `CLAUDE.md` (project) and `/Users/peterpitcher/Cursor/CLAUDE.md` (workspace). Last checked against the repo on 24 December 2026; where the code and this file disagree, the code wins.

## 1. Project background and constraints

CheersAI 2.0 is a ground-up rebuild of v1. Core value: an owner creates one piece of content, the AI generates platform-specific copy, and the pipeline publishes it reliably with no manual intervention after approval.

Constraints that shaped the build:

- Replace in place: v1 went offline while v2 was built in the same repository, and the v1 schema survives as `supabase/baseline/v1_baseline.sql`.
- Security first: social tokens are encrypted at rest (`src/lib/token-vault`).
- Europe/London only; no multi-timezone support.
- Facebook and Instagram, each with different rate limits, token lifecycles and content formats. Google Business Profile was part of the original scope and was removed in June 2026.
- Background jobs: Vercel Cron runs the schedule and the `publish-queue` edge function sends Facebook and Instagram posts. Upstash QStash carries the food campaign job only.
- Observability: Axiom for structured logging.

Historical planning documents: `docs/redesign-plan/`, `docs/superpowers/`, `docs/plans/` and `tasks/archive/`.

## 2. Technology stack (from `package.json`)

| Area | Package and version |
|---|---|
| Framework | `next` 16.5.2 (App Router, `next build --webpack`), `react` and `react-dom` 19.3.1 |
| Language and tooling | TypeScript 5 (strict), ESLint 9 with `eslint-config-next` 16.2.6 (flat config in `eslint.config.mjs`), `tsx` 4 for scripts, `dotenv` 17 |
| Styling | Tailwind CSS 4 via `@tailwindcss/postcss`, `tailwind-merge` 3, `class-variance-authority` 0.7, `clsx`, `tailwindcss-animate`, Radix UI (dialog, label, separator, slot, tooltip), `lucide-react`, `framer-motion` 12, `@dnd-kit` (core, sortable, utilities), `recharts` 3, `sonner` 2 |
| Forms and validation | `react-hook-form` 7, `@hookform/resolvers` 5, `zod` 4 |
| Data | `@supabase/supabase-js` 2.89, `@supabase/ssr` 0.8, `@tanstack/react-query` 5.108 (+ devtools) |
| Background and infra | `@upstash/qstash` 2, `@axiomhq/js` 1, `p-limit` 7 |
| External services | `openai` 6.49, `resend` 6.47, `@sentry/nextjs` 11.28, `stripe` 22.6 (API version pinned to `2026-08-26.dahlia` in `src/lib/billing/stripe.ts`) |
| Dates | `luxon` 3.7 (`@types/luxon`) |
| Images | `sharp` 0.35 (declared in `serverExternalPackages`), `satori` 0.33, `text-to-svg` 3 |
| Testing | `vitest` 4 with `@vitest/coverage-v8`, `@testing-library/react` 16, `@testing-library/jest-dom` 6, `jsdom` 29, `msw` 2, `@playwright/test` 1.66, `autocannon` 9 (`perf:load-test`) |

Runtime: Node 24.x (`engines`, `.nvmrc`), npm with `package-lock.json`, deployed on Vercel in `lhr1`, Supabase PostgreSQL with RLS on every table. Path alias `@/*` maps to `./src/*` in both `tsconfig.json` and `vitest.config.ts`. `next.config.ts` also wires `securityHeaders` (`src/lib/security/headers.ts`) and `legacyHostRedirects` (`src/lib/routing/legacy-host-redirects.ts`) and allows `**.supabase.co` as an image host.

Not in this project (despite older notes): `libphonenumber-js`, Lightning CSS, Prettier config, Jest, any Google Business Profile SDK.

## 3. Layer map

| Layer | Location | Contains | Depends on |
|---|---|---|---|
| Presentation | `src/components/`, `src/features/<domain>/` | Server and Client Components, UI primitives, feature forms and views | `lib/`, types, design tokens in `globals.css` |
| Business logic | `src/lib/<domain>/` | OpenAI prompts and post-processing, Meta clients, scheduling and conflict detection, banner rendering, publish queue and pre-send checks | Supabase clients, external SDKs |
| Data access | `src/lib/supabase/`, `src/lib/auth/`, `src/lib/*/data.ts` and `*/queries.ts` | Client factories, auth helpers, query builders, hand-written row mappers | Supabase SDK, `src/env.ts` |
| Server actions | `src/app/actions/`, `src/app/(app)/*/actions.ts` | Authenticated mutation entry points | `requireAuthContext()`, business logic |
| API routes | `src/app/api/` | Cron triggers, the QStash food job webhook, OAuth callbacks, internal render route, tournament feed, booking-conversion ingest | Service-role client, provider clients |

Data flow: auth context is server-initialised and exposed read-only through `src/components/providers/auth-provider.tsx`; React Query (`app-providers.tsx`) handles client fetching; UI state is local; toasts are Sonner via `toast-provider.tsx`; server state is Supabase with account-level RLS.

### Key abstractions

- **Server action**: `'use server'`, `requireAuthContext()`, Zod validation, service-role write scoped by `account_id`, `revalidatePath()`, and `logPublishAuditEvent()` where the pipeline is touched. Return shape `Promise<{ success?: boolean; error?: string }>`.
- **Supabase clients**: `createServerSupabaseClient()` (cookie, RLS), `createServiceSupabaseClient()` and `tryCreateServiceSupabaseClient()` (service role), `createBrowserSupabaseClient()`.
- **Row mapping**: no `fromDb<T>()` utility exists; each domain maps `snake_case` to `camelCase` by hand (for example `src/lib/management-app/mappers.ts`).
- **Scheduling**: `src/lib/scheduling/conflicts.ts` (double-booking prevention), `proximity-label.ts` and `spread.ts`, Luxon with calendar-day semantics.
- **Banner rendering**: `src/lib/banner/render-server.ts` and `config.ts`, sharp plus text-to-svg with an embedded font, served through `/api/internal/render-banner`.
- **AI**: `src/lib/ai/client.ts`, `prompts.ts`, `voice.ts`; pillar-based prompts, brand voice, proof points, deterministic post-processing.
- **Meta**: `src/lib/meta/marketing.ts` (OAuth exchange, Marketing API, campaign creation), `src/lib/campaigns/interest-targeting.ts`. Stored social tokens are read through `src/lib/providers/token-helpers.ts`; organic Facebook and Instagram calls live in `supabase/functions/publish-queue/providers/`.
- **Token vault**: `src/lib/token-vault` (`encryptPayload`, `decryptPayload`, `getKey`, `getCurrentKeyVersion`), AES-256-GCM with versioned keys.
- **Errors**: `isSchemaMissingError()` in `src/lib/supabase/errors.ts`; `requireAuthContext()` treats `session_not_found` as unauthenticated and redirects to `/auth/login`; tournament debug helpers `tournamentDebug()` and `redactId()` in `src/lib/tournament/debug.ts`.

### Entry points

| Location | Responsibility |
|---|---|
| `src/app/layout.tsx` | Fonts, global styles, `AppProviders` |
| `src/app/(app)/layout.tsx` | `getCurrentUser()` gate, redirects to `/auth/login` or `/no-access`, app shell |
| `src/app/(app)/planner/page.tsx` | Calendar with month, status and image filters |
| `src/app/(app)/create/page.tsx` | Multi-step create flow (campaign, generation, preview, publish) |
| `src/app/(app)/campaigns/page.tsx` and `[id]/page.tsx` | Paid campaign list with Meta sync, detail with performance metrics |
| `src/app/(app)/settings/page.tsx` | Social connections (OAuth), brand voice, posting defaults |

## 4. API route surface (`src/app/api/`)

`admin/brand-export`, `admin/signups`, `booking-conversions`, `brand/active`, `content/[id]`, `create/event-artwork`, `create/generate`, `cron/*` (see section 5), `feed/[tournamentId]`, `internal/link-in-bio-timing`, `internal/render-banner`, `link-page/image`, `link-page/track`, `monitoring`, `oauth/[provider]/callback`, `oauth/facebook-ads/callback`, `planner/activity`, `settings/data-export`, `social/deauthorize`, `social/delete-data`, `stripe/webhook` (Stripe-signed, not behind the login gate), `tournaments/base-image`, `webhooks/qstash-food-materialise`.

## 5. Scheduled jobs

Vercel Cron (`vercel.json`; Vercel evaluates schedules in UTC), all authenticated with `CRON_SECRET` through `verifyCronAuth()`:

| Route | Schedule | Purpose |
|---|---|---|
| `/api/cron/publish-scheduler` | every minute | invoke the `publish-queue` edge function, which sends due Facebook and Instagram posts |
| `/api/cron/google-wording` | every 2 minutes | Writes Google wording with the AI for Google posts still waiting for it (`wording_source` `awaiting_ai`), two a run, checked against the Facebook copy so no fact is added; falls back to the Facebook wording after three refused drafts (`tasks/SPEC-gbp-separate-posts.md` D15). Calls nothing outside the database when nothing is waiting |
| `/api/cron/google-posts` | every minute | Google versions of Facebook feed posts, for brands with the Google switch and an active Google connection only: create them for new posts, send the due ones, check Google's moderation state, raise Google alerts (`tasks/SPEC-gbp-posting-reintroduction.md` D12). Separate from `publish-scheduler`; does nothing outside the database while no brand qualifies |
| `/api/cron/platform-send` | every minute | LinkedIn and Pinterest sender, from `platform_send_jobs`: makes jobs for scheduled posts and sends the due ones, for brands with the platform switch on or unfinished jobs. Does nothing outside the database while no brand qualifies |
| `/api/cron/notify-failures` | every 5 minutes | alert on publish failures (reads `publish_jobs` only, so never Google versions) |
| `/api/cron/retry-capi-conversions` | hourly at :20 | retry booking-conversion sends |
| `/api/cron/reconcile-billing` | 04:30 daily | bring each brand's subscription into line with Stripe |
| `/api/cron/purge-trash` | 03:15 daily | purge soft-deleted content |
| `/api/cron/data-retention` | 03:45 daily | enforce the data retention periods (`public.run_data_retention`), then email the operator any offboarded brand past its purge date (`docs/runbooks/data-retention.md`) |
| `/api/cron/sync-meta-campaigns` | 06:00 daily | pull Meta campaign performance |
| `/api/cron/optimise-meta-campaigns` | 06:30 daily | run the campaign optimiser |
| `/api/cron/refresh-platform-tokens` | 07:30 daily | renew Pinterest tokens before they lapse |
| `/api/cron/notify-expiring-connections` | 08:00 daily | warn about expiring tokens |
| `/api/cron/check-event-order` | 06:45 daily | in-app notice for scheduled event posts that break the event-order rule (`tasks/SPEC-daily-event-order-check.md`) |
| `/api/cron/sync-post-results` | 05:15 daily | store each published feed post's Meta results for Analytics (`tasks/SPEC-post-results.md`) |
| `/api/cron/materialise-food-windows` | Sundays 01:00 | extend rolling food campaigns (no-op unless `FOOD_AUTO_MATERIALISE_ENABLED`) |

Route that exists but is not in `vercel.json`: `/api/cron/publish` (a 410 tombstone). `/api/cron/token-health` was removed on 2026-09-26, with its nightly schedule (`tasks/SPEC-remove-token-health-cron.md`): it would have emailed offboarded brands and people who disconnected on purpose every night. There are no Supabase-side schedules: the live project has neither `pg_cron` nor `pg_net` installed (checked 2026-09-26), so the `publish-queue` edge function runs only when something invokes it (see `docs/runbook.md` section 11). `supabase/config.toml` only declares the function.

## 6. Environment variables

`src/env.ts` is the canonical list. In production it throws when required variables are missing, when `TOKEN_VAULT_KEY` is not exactly 64 hex characters, when `NEXT_PUBLIC_SITE_URL` is unset, or when `VERCEL_ENV` is `production` and a Turnstile key is one of Cloudflare's test keys. `SKIP_ENV_VALIDATION=1` bypasses the check.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase project and anon key (public) |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role key, server only |
| `NEXT_PUBLIC_SITE_URL` | Deployed base URL for redirects and links |
| `TOKEN_VAULT_KEY`, `TOKEN_VAULT_KEY_VERSION` | AES key (64 hex) and version for encrypting OAuth tokens |
| `NEXT_PUBLIC_FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Meta app credentials |
| `META_GRAPH_VERSION`, `NEXT_PUBLIC_META_GRAPH_VERSION` | Pinned Graph API version (server and client) |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | The LinkedIn app for company page posting (server only, optional). Without both, the LinkedIn card says the connection is not set up yet. Redirect URI `${NEXT_PUBLIC_SITE_URL}/api/oauth/linkedin/callback` |
| `PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET` | The Pinterest app for pins (server only, optional). Without both, the Pinterest card says the connection is not set up. Redirect URI `${NEXT_PUBLIC_SITE_URL}/api/oauth/pinterest/callback` |
| `PINTEREST_API_BASE_URL` | Optional. Sign-in token calls and API calls use this host instead of `https://api.pinterest.com/v5`, for Pinterest's sandbox. Brands must reconnect after it changes |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI key; copy model override (default `gpt-5.5`, `DEFAULT_COPY_MODEL` in `src/lib/ai/models.ts`; image tagging keeps `gpt-4o-mini`) |
| `RESEND_API_KEY`, `RESEND_FROM` | Transactional email; from address in the form `Name <address>` |
| `CRON_SECRET` | Header secret for all `/api/cron/*` routes |
| `OPERATOR_ALERT_EMAIL` | Where operator alerts go. Required in production |
| `GOOGLE_MY_BUSINESS_CLIENT_ID`, `GOOGLE_MY_BUSINESS_CLIENT_SECRET` | Google connection (server only, optional). Without both, the Google card says posting is not set up |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry error reporting. Production only; empty means off |
| `UPSTASH_QSTASH_TOKEN`, `UPSTASH_QSTASH_CURRENT_SIGNING_KEY`, `UPSTASH_QSTASH_NEXT_SIGNING_KEY` | QStash food campaign job and its webhook signature verification |
| `AXIOM_TOKEN`, `AXIOM_DATASET` | Structured logging (silent when unset) |
| `BOOKING_CONVERSION_INGEST_SECRET`, `BOOKING_CONVERSION_ACCOUNT_ID` | Booking-conversion ingest defaults |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe billing, server only and optional at build time (billing says "not set up yet" and the webhook answers 503 without them); test and live mode each have their own. In production only a live key (`sk_live_`, `rk_live_`) counts. Setup and rotation: `docs/runbooks/stripe-billing.md` |
| `STRIPE_PRICE_STARTER_MONTHLY`, `STRIPE_PRICE_STARTER_ANNUAL`, `STRIPE_PRICE_PROFESSIONAL_MONTHLY`, `STRIPE_PRICE_PROFESSIONAL_ANNUAL` | Stripe price ids; mapped to plans only in `src/lib/billing/plans.ts` |
| `STRIPE_PORTAL_CONFIGURATION_ID` | CheersAI's own customer portal configuration (the Stripe account is shared with the management app, whose portal is the account default) |
| `TRIAL_CARD_HASH_KEY` | Repeat free-trial check (`src/lib/billing/trial-card-check.ts`, spec §4.7): HMAC-SHA256 key, exactly 64 hex characters, for the card-fingerprint codes in `trial_card_checks`. Part of the billing group: Checkout, reconcile and the webhook treat a missing or malformed key as "billing not set up" (webhook 503), so it never breaks a build. Production only (Preview has no Stripe keys). Do not rotate casually: a new key stops old codes matching |
| `VERCEL_ENV` | Set by Vercel (`production`, `preview`, `development`); billing refuses a test-mode Stripe key when it is `production`; self-serve sign-up refuses every request when it is `preview` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile on `/signup`, checked by the server (`src/lib/signup/turnstile.ts`). Required in production builds: Production has the real keys for `cheers.orangejelly.co.uk`, Preview Cloudflare's always-pass test keys (`1x00000000000000000000AA`, `1x0000000000000000000000000000000AA`) |
| `MANAGEMENT_ARTWORK_ORIGINS` | Allowed hosts for management-app artwork fetches |
| `MANAGEMENT_APP_ALLOWED_ORIGINS` | Optional extra https origins for the management app connection (the default origin is always allowed) |
| `ENABLE_CONNECTION_DIAGNOSTICS` | Verbose integration logging |
| `FOOD_OPTIMISATION_ENABLED`, `FOOD_AUTO_MATERIALISE_ENABLED`, `NEXT_PUBLIC_ENABLE_FOOD_BOOKING` | Feature flags, default off |

Also read directly from `process.env` (switches, platform and test settings): `BANNER_OVERLAY_DISABLED` (app and `publish-queue`), `BANNER_RENDER_URL` (`publish-queue`), `TOURNAMENT_DEBUG`, `CHEERSAI_ACCOUNT_ID` (ops), `BASE_URL`, `LINK_PAGE_SLUG`, `E2E_AUTH_COOKIE`, `SKIP_ENV_VALIDATION`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_RELEASE`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`.

## 7. Operational scripts

All run with `tsx` against whatever Supabase the environment points at, and name the database before touching it. A script that writes is a **dry run without `--apply`**. For the challenger ads that includes switching on and pausing: `--activate` and `--pause` change nothing without `--apply` beside them. Read the script before running it.

| npm alias | Script | What it does |
|---|---|---|
| `ops:bootstrap-super-admin` | `scripts/ops/bootstrap-super-admin.ts` | Creates the central super-admin for multi-brand access |
| `ops:backfill-connections` | `scripts/ops/backfill-connections.ts` | Backfills social connection records and metadata |
| `ops:backfill-link-in-bio-url` | `scripts/ops/backfill-link-in-bio-url.ts` | Backfills link-in-bio profile URLs |
| `ops:backfill-event-overlays`, `ops:backfill-opt-in-overlays` | `scripts/ops/backfill-*-overlays.ts` | Backfills banner overlay settings on existing content |
| `ops:repair-hidden-media-references` | `scripts/ops/repair-hidden-media-references.ts` | Repairs content that references hidden media |
| `ops:archive-planner-failures` | `scripts/ops/archive-planner-failures.ts` | Archives failed planner jobs |
| `ops:search-meta-interests` | `scripts/ops/search-meta-interests.ts` | Searches Meta interest targeting options |
| `ops:add-weekday-challengers` | `scripts/ops/add-weekday-challenger-ads.ts` | Adds one "walk in" challenger ad to each of The Anchor's four Weekday food campaigns. Read only by default (`--dry-run`, `--status`); `--apply` creates the ads paused, `--activate --apply` switches them on, `--pause --apply` is the rollback. Each writing mode needs the owner's yes at the time (`tasks/SPEC-weekday-food-optimisation.md` section 7) |
| `ops:regenerate-rugby-posts` | `scripts/ops/regenerate-rugby-posts.ts` | Rebuilds a rugby tournament's unpublished posts after the rugby template changes (`--tournament <id>`). Read only by default; `--apply` deletes the unpublished posts and regenerates them through the normal path, never touching published ones. Run it after each template version bump (`tasks/SPEC-rugby-match-posts.md`) |
| `ops:rewrite-event-posts` | `scripts/ops/rewrite-event-posts.ts` | Rewrites the copy of scheduled event posts with the current copy engine (`tasks/SPEC-event-copy-engine.md` B8). A plan run (`--account <id>`, optional `--campaign <id>`) changes no post and writes a before-and-after report and a plan file under `temp/`; `--apply --plan <file>` writes exactly that plan after the owner approves it, only to posts unchanged since; `--rollback --plan <file>` restores the old text |
| `ops:google-versions-existing-schedule` | `scripts/ops/google-versions-existing-schedule.ts` | The deliberate pass that gives posts already scheduled before Google was connected their Google version (decision D8). Dry run by default (`--account <id>`): lists what would be created, held and skipped and why, writes a plan file under `temp/`, creates nothing. `--apply --plan <file> --asked "<owner's words>"` creates exactly that plan, only for posts unchanged since; a second run creates nothing |
| `ops:backfill-media-thumbnails` | `scripts/ops/backfill-media-thumbnails.ts` | Makes the small versions of library pictures that lack them |
| `ops:booking-line-backfill` | `scripts/ops/booking-line-backfill.ts` | Adds booking lines to scheduled posts, from an approved plan file |
| `ops:calendar-fill` | `scripts/ops/calendar-fill.ts` | Plans and writes calendar fill posts, from an approved plan file |
| `ops:rotate-vault-key` | `scripts/ops/rotate-vault-key.ts` | Moves stored secrets to the current vault key |
| `ops:invoke` | `scripts/ops/invoke-function.ts` | Invokes a Supabase edge function by name (`publish-queue` is the only one) |
| `ops:seed-world-cup` | `scripts/ops/seed-world-cup-2026.ts` | Seeds the World Cup 2026 tournament fixtures |
| (none) | `scripts/ops/diagnose-publishing.ts` | Stuck-job diagnosis (reads only) |
| `db:rebuild` | `scripts/db-local-rebuild.sh` | Local `supabase db reset` with the v1 baseline staged and then removed |
| `perf:load-test` | `scripts/load-test-planner.ts` | Autocannon load test of the planner |
| (none) | `scripts/build-v1-baseline.py`, `scripts/export-social-copy-csv.mjs`, `scripts/sql/artwork-coverage.sql` | Baseline builder, copy export, artwork coverage query |

`ops:regenerate-story-derivatives` was removed on 29 September 2026 with the `media-derivatives` edge function it called. That function was retired because nothing in the app used it, it had failed to start on every call for about a year, and library uploads build their image sizes in the browser (`tasks/SPEC-retire-media-derivatives.md`).

## 8. Conventions

Naming: components PascalCase (`BannerOverlay.tsx`) though many feature files are kebab-case (`planner-calendar.tsx`); helpers camelCase, verb-first; hooks `use` prefix; constants `UPPER_SNAKE_CASE`; interfaces and union type aliases PascalCase (`interface ComponentNameProps`); enum-like values as string unions; DB columns `snake_case`, TypeScript properties `camelCase`; server actions camelCase with a verb (`createTournament`, `deleteCampaign`); tests `.test.ts(x)` either co-located or mirrored under `tests/`.

Style: 2-space indentation, trailing commas in multi-line literals, explicit return types on exported functions, `import type` for types, no `any` without a justifying comment, named exports everywhere except Next.js route files (pages, layouts, route handlers) which must default-export, barrel files avoided in favour of direct imports, private helpers left unexported. Quote style is mixed across the codebase; match the file you are editing. Lint runs `eslint-config-next` core-web-vitals and typescript presets (including jsx-a11y and hooks rules) with zero warnings allowed in CI.

Error handling: Zod schemas in `src/lib/*/validation.ts`, `schema.parse()` inside try/catch in server actions, errors returned to the caller in the `{ success, error }` shape and surfaced as toasts; no silent failures. Validators return `{ ready: boolean; missing: string[] }` style results.

Logging: `createLogger('<scope>')` from `src/lib/logging` for structured logs (Axiom), correlation helpers in `correlation.ts`; tournament code uses `tournamentDebug(redactId(id), ...)`. Log entry and exit of long operations, state transitions, external API calls when safe, and never a plaintext token.

Comments: explain date and timezone logic (GMT/BST transitions), non-obvious business rules, workarounds with their reason, complex regex or transforms. Exported functions carry a short JSDoc; parameters only when non-obvious.

Function and module design: 20 to 50 lines, one job per function, at most 3 or 4 parameters (use an options object beyond that), optional parameters last. Feature code in `src/features/<feature>/`, shared logic in `src/lib/<domain>/`, types in `src/types/<domain>.ts`, server actions in `src/app/actions/<domain>.ts` or next to the route.

Framer Motion: page transitions and micro-interactions only; prefer `transform` and `opacity`; animations are stubbed in unit tests. Resend: all transactional email goes through it; `RESEND_FROM` uses the `Name <address>` form. That includes every auth email (magic links, password resets, invites, sign-up confirmations), rendered by `src/lib/auth/email-links.ts`, `src/lib/team/invitation-email.ts` or `src/lib/signup/emails.ts`. Each one-time sign-in link in them is made with the service-role `auth.admin.generateLink` and lands on `/auth/confirm`, whose button verifies it. Nothing in the app calls `signInWithOtp`, `resetPasswordForEmail` or `inviteUserByEmail`, so the app no longer sends through Supabase's built-in mailer or its dashboard templates. Supabase's own public endpoints still exist, though: `/auth/v1/otp` (and likewise `/auth/v1/recover`), called directly with the public key, would email a Supabase-mailer link to an existing login. No login is created that way, because public sign-up is off.

## 9. Related documents

- `docs/runbook.md`: monitoring, incident response, scheduled jobs, media pipeline, email alerts, connection metadata and diagnostics.
- `docs/runbooks/`: `credential-rotation.md`, `customer-offboarding.md`, `data-retention.md`, `meta-app-review.md`, `paid-meta-ads.md` (how to build, check, launch and run a paid campaign), `publish-outage.md`, `stripe-billing.md`, `token-reconnection.md`.
- `tasks/README.md`: live specs and plans.
- `docs/architecture/`: `overview.md`, `routes.md`, `server-actions.md`, `data-model.md`, `relationships.md`.
- `docs/database-schema.md`, `supabase/SCHEMA.md`, `.claude/schema.md`: schema snapshots (the live database wins).
- `docs/integration-spec.md`, `docs/api-feed.md`, `docs/api-contracts.md`: provider and API contracts (the GBP section is historical).
- `docs/brand-writing-standard.md`, `docs/content-guidelines.md`, `docs/ui-guidelines.md`: copy and UI standards.
- `docs/technical-design.md`, `docs/redesign-spec.md`, `docs/cheersai-rebuild-prd.md`: rebuild design history.
- `tasks/ADS-PLAYBOOK-the-anchor.md`: verified paid-ads facts and brief template (process: `docs/runbooks/paid-meta-ads.md`).
