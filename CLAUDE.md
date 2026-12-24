# CLAUDE.md, CheersAI 2.0

Workspace standards (stack defaults, TypeScript, Tailwind, Supabase, Git, testing, server actions) live in `/Users/peterpitcher/Cursor/CLAUDE.md`: read that first. This file holds only what is unique to this repo. `AGENTS.md` is a relative symlink to this file so Codex and Cursor read the same rules. Longer reference material (layer map, conventions, full env table, ops scripts, cron schedule) is in `docs/agent-reference.md`.

## What this is

CheersAI is an AI-assisted social media tool for hospitality venues. An owner creates a piece of content once, the AI adapts it per platform, and the publishing pipeline schedules, preflight-checks and delivers it to Facebook and Instagram with no manual work after approval. It also builds and monitors paid Meta campaigns. The first and main customer is The Anchor; the app lives at `cheers.orangejelly.co.uk`.

## Stack: where this repo differs from the workspace default

- Next.js **16.2** App Router (workspace default is 15), React 19.2, Tailwind v4, TypeScript strict. Node **24.x** (`engines`, CI and Vercel), npm with `package-lock.json`.
- `npm run build` runs `next build --webpack`: webpack, not Turbopack. The build type-checks against `tsconfig.build.json` (src only); `npm run typecheck` uses `tsconfig.json`, which also covers `tests/` and `scripts/`, so the two can disagree.
- Tests are **Vitest 4** (node environment, `TZ` defaults to Europe/London; `npm run test:utc` runs the suite under UTC) plus **Playwright** for e2e. Not Jest.
- No `middleware.ts` or `proxy.ts`. The auth gate is `src/app/(app)/layout.tsx` calling `getCurrentUser()` (redirects to `/auth/login` or `/no-access`); server actions and routes call `requireAuthContext()` from `src/lib/auth/server.ts`.
- Background work: Vercel Cron (`vercel.json`, region `lhr1`) for scheduling, and one Supabase edge function (`publish-queue`) that sends every Facebook and Instagram post. **Upstash QStash** carries the food campaign job only; its publish path does not run. Uploads build their image sizes in the browser; there is no server-side derivatives function.
- Logging is **Axiom** via `createLogger()` in `src/lib/logging`. Auth rate limits live in our own database (`src/lib/auth/rate-limit.ts` calling `public.consume_rate_limit`, keys HMAC'd with a key derived from `TOKEN_VAULT_KEY`); a limiter failure refuses sign-in rather than allowing it.
- `cheersai.uk` is retired and 307-redirects to the new host (`src/lib/routing/legacy-host-redirects.ts`), browser traffic only.

## Commands

```bash
npm run dev                 # local server on :3000
npm run lint:ci             # eslint --max-warnings=0 (what CI runs; `npm run lint` is the lenient form)
npm run typecheck           # tsc --noEmit against tsconfig.json
npm run test:ci             # CI=1 vitest run (`npm test` is watch mode)
npm run ci:verify           # lint:ci + typecheck + test:ci + test:utc + build; all must pass before a PR
npm run test:e2e:smoke      # Playwright smoke suite; needs E2E_TEST_EMAIL, E2E_TEST_PASSWORD, BASE_URL
npm run db:rebuild          # reset the LOCAL Supabase DB with the v1 baseline staged (see gotchas)
npm run ops:<name>          # tsx scripts in scripts/ops/ (catalogue in docs/agent-reference.md)
```

CI (`.github/workflows/ci.yml`) runs typecheck, lint, the tests (test:ci and test:utc) and build as separate jobs, then `supabase db lint` on a from-scratch local database and the e2e smoke suite when credentials are configured.

A local production build (`npm run build`, then `npx next start`) needs `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. For the public site standard check (previews sit behind Vercel sign-in, so it runs against a local build), put Cloudflare's published test keys (`1x00000000000000000000AA` and `1x0000000000000000000000000000000AA`) in the worktree's copy of `.env.local`, never in a committed file.

## Architecture

```
src/app/                (app) authenticated routes, (auth), (public), actions/ (server actions)
src/app/api/            cron/, webhooks/ (QStash), oauth/, internal/ (banner render), feed/, booking-conversions/
src/features/<domain>   feature components: analytics, campaigns, connections, create, library,
                        link-in-bio, planner, publishing, settings, tournament
src/lib/<domain>        domain logic: ai, banner, campaigns, meta, providers, publishing, scheduling,
                        token-vault, management-app, supabase, security, logging, and more
src/types/              central types        src/env.ts   Zod env validation
supabase/               migrations/, baseline/ (v1 baseline, NOT a migration), functions/, SCHEMA.md snapshot
tests/                  mirrors src/ (co-located src/**/*.test.ts also run)     e2e/  Playwright
tasks/                  SPEC-*.md, PLAN-*.md, RUNBOOK-*.md
```

## Domain and business rules

- **Platforms**: Facebook and Instagram (`MetaPlatform`) are published by the publish worker, `supabase/functions/publish-queue`. LinkedIn company pages (`accounts.linkedin_enabled`) and Pinterest pins (`accounts.pinterest_enabled`) are built for switched-on brands (`tasks/SPEC-linkedin-pinterest-and-new-brands.md`): connections (`src/lib/connections/linkedin-*.ts`, `pinterest-*.ts`), wizard, planner and sending by the `platform-send` cron (`src/lib/platform-send/`), with Pinterest tokens renewed daily by `refresh-platform-tokens`. `src/lib/platforms/registry.ts` is the one definition of the platform values; use `creatablePlatformsForBrand` and `isBlockedPlatform` on the server. A LinkedIn or Pinterest item never gets a `publish_jobs` row and never goes to the worker or QStash: it is sent from a `scheduled` content item with a time, through `platform_send_jobs`. Google Business Profile was removed deliberately (`tasks/SPEC-weekly-recurrence-story-gbp-removal.md`, June 2026) and is being rebuilt for the owner's own profiles only, behind the super-admin switch `accounts.google_posts_enabled` (`tasks/SPEC-gbp-posting-reintroduction.md`). Shipped: the data and switch, the Google connection with its location picker (`src/lib/connections/google-*.ts`) and publishing (`src/lib/google-posts/`): a `gbp_posts` row is the Google post made from one Facebook feed post, sent by the every-minute `google-posts` cron, never by the publish worker. Google approved API access on 17 November 2026 and The Anchor has posted to Google since 26 November 2026. Every Facebook feed post gets a Google post: for an event the earliest is an EVENT post and the later ones are standard posts (`tasks/SPEC-gbp-separate-posts.md`). Each Google post has its own planner tile and page (`/planner/google/[id]`), its own time once moved (`gbp_posts.scheduled_for`), and wording written for Google by the every-2-minutes `google-wording` cron (`src/lib/google-posts/wording.ts`), which may only re-say what the Facebook copy says and falls back to it; `wordingIsFrozen` decides whether the sender still follows the Facebook text. Only posts created after the connection's `metadata.connectedAt` get one automatically, older ones through `scripts/ops/google-versions-existing-schedule.ts`. Do not add Google anywhere outside those two specs. `HANDOFF.md`, `docs/integration-spec.md` and older plans still mention GBP and are stale on that point.
- **Tenancy**: a "brand" is a `public.accounts` row and every content table is `account_id`-scoped. Most reads use the service-role client, so scoping is the code's job: every such query must carry an explicit `.eq('account_id', accountId)`. RLS membership (the `20260714_multibrand_*` migrations) is the second layer; keep both in lockstep. A read that relies on RLS alone (historically `src/lib/content/queries.ts` and `src/lib/media/resolve-thumbnails.ts`) becomes a cross-brand leak once RLS is membership-based.
- **Timezone**: Europe/London everywhere (`DEFAULT_TIMEZONE` in `src/lib/constants.ts`; `accounts.timezone` defaults to it; Vitest and CI set `TZ`). Use Luxon for all date maths and comment GMT/BST edge cases.
- **Publishing pipeline**: Facebook and Instagram posts are sent by the Supabase edge function `supabase/functions/publish-queue`, the live sender. The `publish-scheduler` cron runs every minute and invokes it; tournament publishing (`src/app/actions/tournament.ts`) invokes it directly. The function claims due `publish_jobs` (`queued -> in_progress -> succeeded | failed`, or `held` when the brand's plan does not allow sending), calls Meta and records the result. Production's `publish_jobs` has no `platform` column, which is what makes the scheduler take this path. **Merging does not release it**: after a merge that touches `supabase/functions/`, apply any migration it needs first, then deploy the function from the merged commit (`docs/runbooks/publish-outage.md`) and read back a clean run. `supabase/functions/publish-queue/version.ts` holds a hash of its source, and a test fails until it is updated. **The QStash path does not run in production**: `src/lib/publishing/handler.ts`, `dispatch.ts`, the adapters in `src/lib/providers/` and `/api/webhooks/qstash-publish` never run and are due to be deleted, so do not fix or extend them. Still live beside them: `preflight.ts` (before a post is queued), `canTransition` in `state-machine.ts` (the planner) and `src/lib/providers/token-helpers.ts`. `/api/cron/publish` is a 410 tombstone. If posts stop going out: `docs/runbooks/publish-outage.md`.
- **Paid Meta ads**: campaigns publish **through the app** (`src/lib/meta/marketing.ts`), never by hand in Ads Manager, so the dashboard, performance sync and optimiser all see them. The wizard builds `event` and `evergreen` campaigns (custom promotions use evergreen), plus `food_booking` behind `NEXT_PUBLIC_ENABLE_FOOD_BOOKING`; only what the API layer cannot do is off-app work. **Read and follow the "Meta ads playbook (The Anchor)" in Peter's second brain before any ads brief** (`brain.py show --as claude "Meta ads playbook (The Anchor)"`, moved there 14 December 2026): it holds the account facts, benchmarks, copy guardrails, brief template, the step-by-step process, the pre-launch checklist and the lessons learned. The two old files here are pointers. Re-verify the account facts against Supabase before anything that spends money.
- The Instagram `social_connections.status` value `expiring` is a dead label, not a fault. Nothing in `src/` writes it; the UI only maps it to a badge. Do not report it as needing reconnection.
- Feature flags default off: `FOOD_OPTIMISATION_ENABLED`, `FOOD_AUTO_MATERIALISE_ENABLED` (the weekly cron is a no-op when off) and `NEXT_PUBLIC_ENABLE_FOOD_BOOKING`.

## Integrations and external services

| Service | Where | Notes |
|---|---|---|
| Meta Graph API (Facebook Pages, Instagram) | `src/lib/providers/`, `src/lib/meta/` | OAuth at `/api/oauth/[provider]`; `META_GRAPH_VERSION` pins the version; per-platform limits in `providers/rate-limits.ts` |
| Meta Marketing API (paid campaigns) | `src/lib/meta/marketing.ts`, `src/lib/campaigns/` | Ads OAuth at `/api/oauth/facebook-ads`; daily `sync-meta-campaigns` and `optimise-meta-campaigns` crons |
| OpenAI | `src/lib/ai/`, `src/app/actions/ai-generate.ts`, `src/lib/ai/write-copy.ts` | Copy model `gpt-5.5` (`DEFAULT_COPY_MODEL` in `src/lib/ai/models.ts`), overridden by `OPENAI_MODEL`, unset in production; image tagging keeps `gpt-4o-mini` |
| Resend | `src/lib/email/`, `src/lib/notifications/` | failure and expiring-connection alerts |
| Upstash QStash | `src/lib/qstash/client.ts` | food campaign job; the publish delivery path is unused |
| Axiom | `src/lib/logging/axiom.ts` | structured logs; silent when `AXIOM_TOKEN` is unset |
| Supabase edge function | `supabase/functions/publish-queue` | the live Facebook and Instagram sender |
| The Anchor management app | `src/lib/management-app/` | event artwork import; per-account settings in `management_app_connections`; allowed hosts in `MANAGEMENT_ARTWORK_ORIGINS` |
| Booking conversions ingest | `/api/booking-conversions` | per-brand `bce_` secrets; hourly `retry-capi-conversions` cron |
| Banner rendering | `src/lib/banner/`, `/api/internal/render-banner` | satori, sharp, text-to-svg; fetches only from the project's Supabase Storage host over https |

## Environment variables

`src/env.ts` is canonical (Zod, server and client scoped). Add a variable there before reading it anywhere. Validation throws only in production, so a missing var locally fails later and quietly; `SKIP_ENV_VALIDATION=1` bypasses it (CI builds use it with placeholder Supabase values). Key groups (full table in `docs/agent-reference.md`):

- Supabase: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- Token vault: `TOKEN_VAULT_KEY` (exactly 64 hex characters in production), `TOKEN_VAULT_KEY_VERSION`
- Meta: `NEXT_PUBLIC_FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_VERIFY_TOKEN`, `META_GRAPH_VERSION`, `NEXT_PUBLIC_META_GRAPH_VERSION`
- Queues and secrets: `CRON_SECRET`, `ALERTS_SECRET`, `UPSTASH_QSTASH_TOKEN`, `UPSTASH_QSTASH_CURRENT_SIGNING_KEY`, `UPSTASH_QSTASH_NEXT_SIGNING_KEY`
- Services: `OPENAI_API_KEY` (`OPENAI_MODEL` optional), `RESEND_API_KEY`, `RESEND_FROM`, `AXIOM_TOKEN`, `AXIOM_DATASET`, `NEXT_PUBLIC_SITE_URL` (must be the deployed domain in production)
- Ingest and flags: `BOOKING_CONVERSION_INGEST_SECRET`, `BOOKING_CONVERSION_ACCOUNT_ID`, `MANAGEMENT_ARTWORK_ORIGINS`, `ENABLE_CONNECTION_DIAGNOSTICS`, plus the three feature flags above
- Sign-up: `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (Cloudflare Turnstile on `/signup`; required in production builds; real keys in Production, Cloudflare's test keys in Preview, which a Production build refuses)
- Billing: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, the four `STRIPE_PRICE_*`, `STRIPE_PORTAL_CONFIGURATION_ID`, and `TRIAL_CARD_HASH_KEY` (64 hex characters; the repeat free-trial card check). All optional at build time: a missing or malformed one means "Billing is not set up yet" and the webhook answers 503. Production only; Preview has no Stripe keys (`docs/runbooks/stripe-billing.md`)

`GOOGLE_MY_BUSINESS_CLIENT_ID` and `GOOGLE_MY_BUSINESS_CLIENT_SECRET` are back, optional, for the Google connection; the other `GOOGLE_MY_BUSINESS_*` variables no longer exist. `.env.example` still lists `INTERNAL_RENDER_SECRET` and `INTERNAL_RENDER_URL`, which nothing reads. Secrets live in `.env.local` (gitignored); never commit them.

## Security rules

- Social OAuth tokens are encrypted at rest with `src/lib/token-vault` (AES-256-GCM, versioned keys for rotation). Never store or log a plaintext token; rotation steps are in `docs/runbooks/credential-rotation.md`.
- Cron routes authenticate with `verifyCronAuth()` (`src/lib/security/cron-auth.ts`): `Authorization: Bearer` or `x-cron-secret` header only, timing-safe comparison, query-string secrets rejected. QStash webhooks verify the QStash signature. Use `src/lib/security/signing.ts` for any new secret comparison.
- Security headers come from `src/lib/security/headers.ts` through `next.config.ts`; keep them there so they stay unit-tested.
- The service-role client bypasses RLS, so every service-role query must scope by `account_id` (see Tenancy).

## Supabase specifics (deviations from the workspace rule)

- Clients, all in `src/lib/supabase/`: `createServerSupabaseClient()` (cookie session, respects RLS), `createServiceSupabaseClient()` and `tryCreateServiceSupabaseClient()` (service role), `createBrowserSupabaseClient()` (client components).
- There is **no `fromDb<T>()` helper** here: map `snake_case` rows to `camelCase` types by hand in the domain's `data.ts` or `mappers.ts`.
- There is **no generic `logAuditEvent()`**: publishing writes to `audit_log` through `logPublishAuditEvent()` in `src/lib/publishing/audit.ts`. Other mutations are not audited today.
- `isSchemaMissingError()` in `src/lib/supabase/errors.ts` detects migration gaps (production logs them, dev falls back quietly).
- `supabase/SCHEMA.md` is a snapshot; the live schema wins (workspace rule). Specs refer to the live project as `cheersai2.0` (`nbkjciurhvkfpcpatbnt`).
- RLS is on for every table; add matching policies for any new multi-tenant table or the session-scoped client will see nothing.

## Testing

- Vitest picks up `tests/**/*.test.ts` and co-located `src/**/*.test.ts(x)`; both conventions are in use. Coverage thresholds in `vitest.config.ts`: `src/lib/auth` 80%, `src/lib/publishing` 85%, `src/lib/scheduling` 90%.
- `tests/setup.ts` stubs `localStorage` and Framer Motion (the node environment has no DOM). MSW handlers live in `tests/msw/` and a Supabase mock in `tests/helpers/mock-supabase.ts`.
- Mock OpenAI, Resend, Meta and Supabase; a unit test must never reach a live service.
- Playwright: `e2e/tests/smoke` and `e2e/tests/full`, chromium only, real login via `E2E_TEST_EMAIL` and `E2E_TEST_PASSWORD`.

## Known gotchas and past bugs

- **Vercel builds start without webpack's cache** (`buildCommand` in `vercel.json`). On 24 December 2026 two production builds in a row crashed inside webpack (`WasmHash`, "reading 'length'") while the same code built as a preview; the cache restored from the last production build is the likely cause. Keep the step unless Next.js is known to have fixed it.
- **The v1 baseline is not a migration.** The v2 chain assumes v1 objects that no migration creates. `npm run db:rebuild` and CI copy `supabase/baseline/v1_baseline.sql` to `supabase/migrations/20260519230001_v1_baseline.sql`, run the reset, then delete it. Never commit or push that staged file.
- **A rebuild is reshaped to production at the end.** `20260926130000_local_rebuild_matches_production.sql` turns the v2-shaped tables the chain builds (content_items, publish_jobs, social_connections, oauth_states, notifications, link_in_bio_*, and others) into production's v1 shape and copies production's grants; it does nothing on production. A later migration must target production's shape (text status columns, no `publish_jobs.platform`), and must state its own grants. `supabase/tests/local_rebuild_matches_production_verify.sql` checks a rebuild.
- **MCP migrations are recorded under their apply time.** The Supabase MCP `apply_migration` tool records a migration in production under the time it ran (UTC), not the file's timestamp, and the CLI matches migrations by version alone. So in the same PR, after applying and before merging, rename the file to the version production recorded (check with `list_migrations`, read only), and before merging any migration PR compare `list_migrations` with `supabase/migrations`. Older drift and its fix: `tasks/SPEC-migration-history-alignment.md`.
- `src/lib/scheduling/proximity-label.ts` is duplicated in `supabase/functions/publish-queue/banner-label.ts`; change both.
- Legacy host redirects are 307 and browser-only: a cross-origin redirect strips `Authorization`, so server-to-server callers must target `cheers.orangejelly.co.uk` directly.
- Instagram media-fetch failures (Meta error code 9004) are transient and retried (PR #45); do not treat them as hard failures.
- The scheduler checks for a `platform` column on `publish_jobs` and calls the edge function when it is missing, which is always the case in production. Keep that check until the unused path is deleted, and never add the column.
- Multi-brand: reads that rely on RLS alone leak across brands once membership RLS is on (see Tenancy).
- The GSD commands (`/gsd:quick`, `/gsd:debug`, `/gsd:execute-phase`) were archived on 2026-07-03 and do not exist; `.planning/` is their residue.
- Root `HANDOFF.md` and `BACKLOG.md` are status snapshots from the rebuild, not current instructions (HANDOFF still describes a GBP provider that no longer exists).

## Planning workflow

For anything beyond a trivial edit, work through `tasks/`: write `tasks/SPEC-<slug>.md` before changing code (what changes, why, the rollback, and anything that must deploy before a production setting is flipped); use `tasks/PLAN-<slug>.md` for multi-PR work. Record decisions in the spec as they are made; open questions belong in chat, never in a file. Finish with `npm run ci:verify`.
