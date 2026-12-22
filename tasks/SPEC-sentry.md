# SPEC: Sentry error tracking

Peter, 19 December 2026: every app reports its errors to Sentry (one Sentry project per app). This ports the finished version from the till (`theAnchor/epos`, `docs/error-reporting.md`).

## Goal

Know within minutes when CheersAI throws, with the server's real words and the route it was in, without sending anyone's personal data and without ever slowing or breaking an answer, a publish or a build.

## Design

- Off unless `NEXT_PUBLIC_SENTRY_DSN` is a well-formed Sentry DSN AND `NODE_ENV` is `production`. A malformed DSN is treated as off: it never fails a build or the app. Settings live in `src/lib/sentry/settings.ts` (not `src/env.ts`, which throws on import and is too big for browser code). Each variable is referenced literally so Next inlines it.
- No `withSentryConfig`, no source maps, no `tunnelRoute`, no tracing, no replay. `next.config.ts` only gains an `env` entry for two labels (`NEXT_PUBLIC_SENTRY_ENVIRONMENT` from `VERCEL_ENV`, `NEXT_PUBLIC_SENTRY_RELEASE` from `VERCEL_GIT_COMMIT_SHA`). `serverExternalPackages` and `outputFileTracingIncludes` are untouched.
- Server: `src/instrumentation.ts` starts `src/lib/sentry/server.ts` and forwards `onRequestError`. Sentry v11 ignores `sendDefaultPii`, so `dataCollection` switches every item off explicitly (`options.ts`). Only a short list of Sentry integrations is kept, plus `captureConsoleIntegration({ levels: ['error'] })` so the roughly 160 direct `console.error` calls are reported.
- Our logger (`log.error`) hands the error to a reporter held on `globalThis` (`reporter.ts`); the console line the logger also writes (a string starting `{"level":`) is ignored by the console integration, so nothing is reported twice.
- Browser: `src/instrumentation-client.ts` listens for uncaught errors and refused promises. The SDK is fetched (`import()`) only after the first error and sends through our own `POST /api/monitoring`, so the Content Security Policy does not change.
- Every event goes through `scrubEvent`, then a throttle (the same fault once in five minutes per server or browser). Reporting never throws, never delays an answer, never blocks.
- `/api/monitoring`: no sign-in (a page that failed to load has errors too); 200 KB cap; 60 reports a minute per address (`src/lib/client-ip.ts`) from a small in-memory limiter with bounded memory; forwards only to our own DSN; sends no cookie or caller address on.
- Pages: `src/app/global-error.tsx` and `reportBrowserError` in `src/app/(app)/campaigns/error.tsx`.

## What is sent

Error type and message, stack frames (file, line, no variable values), route, correlation id (tag), the logger's free-form metadata after scrubbing, release and environment, the browser's name, and a user id only if one is given.

## What is not sent

Cookies, headers other than user-agent, request bodies, query strings and fragments of any address, internet addresses, variable values, what was clicked or typed, console lines other than errors, and (by pattern, in text and by key name): OAuth codes and state, Meta/Facebook/Instagram access tokens, Supabase magic-link `token` and `token_hash`, JWTs, Stripe keys and `whsec_`, OpenAI `sk-` keys, `sbp_` and `sb_secret_` keys, Resend `re_` keys, signed URL signatures, emails, phone numbers, card-length numbers, and any 40+ character token. Uuids are kept.

Secret-bearing addresses found in `src`: all in query strings (`/auth/confirm?token_hash=`, `/auth/callback?code=`, `/api/oauth/[provider]/callback?code=&state=`, `/api/oauth/facebook-ads/callback`), which the query rule removes. No route puts a secret in a path segment (`/l/[slug]` is a public slug; `/api/feed/[tournamentId]`, `/api/content/[id]` are ids).

## Tests

Scrubber (every pattern, uuids kept, input not mutated), throttle, options, settings (malformed DSN is off), browser reporter (lazy load, SDK import fails, SDK throws, expected errors dropped), server (real SDK with the outgoing envelope caught; console errors reported and scrubbed; logger lines not reported twice), logger (sink called, metadata scrubbed, sink throwing does not break the log), instrumentation (off without a DSN, a broken SDK never stops start-up), monitoring route (own-DSN only, size, rate, tunnel fails gives 502), limiter, and `next.config.ts` guards. No test reaches the network.

## Rollback

Remove `NEXT_PUBLIC_SENTRY_DSN` in Vercel and redeploy; or revert the PR. Setting the variable in Production (value is built in, redeploy needed) is the go-live step and is Peter's.

Live: Peter accepted Sentry's Data Processing Addendum on 22 December 2026, and the variable was set in Production that day (#255 named Sentry as a provider and added the refused-row, internet address and free-text rules to the scrubber).
