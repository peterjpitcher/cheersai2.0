# Copy engine B3 in the create wizard (2026-10-17)

Spec: `tasks/SPEC-event-copy-engine.md` (B3); branch `feat/wizard-campaign-plan`, after #194.

- [x] Server: generateContent and regenerateWithModifier accept a campaign plan, check it (event briefs only, a known
      job, a place within 12 posts, bounded first lines and questions), take the host from the brief, pass it to writeCopy
- [x] Wizard: event slots written one at a time in send order, each with its job, place, the other posts' first lines
      and questions, and the question budget; a single-slot rewrite sees every other post; other content unchanged
- [x] Each card shows its job above its copy; the job is stored with the slot's copy
- [x] Job planner: a post after the event day is a fresh angle, never a last call
- [x] Tests: send order and one write at a time, the plan per slot, job labels, single-slot rewrite and refine chip,
      other content three at a time; the server check; the plan builder always passes it; mutation check (each
      behaviour switched off makes its test fail)
- [x] Browser run (owner's yes to restart Docker): dev server on Node 24 against the local Supabase, throwaway brand
      and login, a five-post music bingo event. The five writes ran one after another; jobs Announce, How it works,
      Dress-up and prizes, Last call, Tonight; each post was sent the openings and questions of the posts before it;
      regenerating the 30 October post sent the other four posts' openings. gpt-4o-mini still repeated an opening,
      asked a question where none was allowed and led a rewrite with the same detail as a later post: the plan is
      right, the model follows it only part of the time. Test data, `.env.local` and the launch entry removed after
- [x] `SKIP_ENV_VALIDATION=1 npm run ci:verify` on Node 24.21.0: lint (0 warnings), typecheck, 4,808 tests in London
      and UTC; its build step needs CI's placeholder Supabase values in a worktree without `.env.local`, and passed
      with them. The first commit also checked alone (typecheck, 600 related tests)
- [x] Pushed `feat/wizard-campaign-plan` and opened a PR against main; no merge, no deploy

# Service pages in the homepage style (2026-09-30)

Spec: `tasks/SPEC-service-pages-homepage-style.md`; branch `feat/service-pages-homepage-style`.

- [x] Shared shell: `AuthCard` draws the ink band, grid, glow, logo, white card and footer; optional hero panel
- [x] `Button` gains the homepage call-to-action colours (`cta`) and height (`xl`)
- [x] Sign in, forgot password, set password, confirm, sign-up, venue set-up, no access and invitations use it
- [x] Tests for the shell and the sign-up panel; existing page tests still pass
- [x] Local run (dev server on the local Supabase stack, sign-up switched on locally then off again, a throwaway
      local login signed in through the new sign-in page, then signed out and deleted): every page seen at 1440px
      and 375px, sign-in at 320px; axe (WCAG 2.2 A and AA) reports no violations and nothing scrolls sideways
- [x] lint, typecheck, 4,317 tests in London and UTC, build with CI's placeholder env
- [x] Peter's answers: sign-in line follows the sign-up switch; legal pages and Help get the homepage header and
      footer (`PublicPage`); push and PR
- [x] Tests: sign-in line per switch state and never waits on the read; `PublicPage` never waits on the read and its
      header button follows the switch; legal and help tests still pass
- [x] Local run: sign-up off and on (local flags restored to off), header button and sign-in line follow it,
      first-post guide 404 while off; axe clean at 1440px and 375px on every changed page after the table fix
- [x] Full checks (lint, typecheck, 4,328 tests in London and UTC, build), pushed, PR #179; no merge, no deploy

# OAuth state bound to the person who started it (2026-09-29)

Spec: `tasks/archive/SPEC-oauth-state-bound-to-user.md`; branch `fix/oauth-state-bound-to-user` (finding 9 of the #158 review).

- [x] Read-only check of production's oauth_states: created_by uuid, nullable, no default, no foreign key; 0 rows
- [x] Start paths store created_by: initiateOAuthConnect (Facebook, Instagram, Change Page), startAdsOAuth, createPageChoice
- [x] Finish paths refuse unless created_by is the signed-in user: completeOAuthConnect, readPageChoice and
      claimPageChoice, the Facebook Ads callback (now reads the cookie session)
- [x] Tests per path: happy path, another signed-in user, no session, null created_by, failing dependency;
      in-memory database refuses a non-uuid created_by
- [x] lint, typecheck, 4,171 tests in London and UTC, build with CI's placeholder env; mutation check (each binding
      switched off makes the new tests fail)
- [x] Local run (dev server on the local Supabase stack, throwaway brand, two owners, real cookies): created_by
      written by the real start paths; owner B, signed out and a row without created_by refused on both callbacks
      and the chooser, state left unused, ids-only logs, no Meta call; the full Meta connect was not run
- [x] Commit, push, PR #171; no merge, no deploy, no production database writes

# Homepage: a bigger logo and "made for hospitality" (2026-09-29)

Spec: `tasks/archive/SPEC-homepage-hospitality-and-logo.md`; branch `feat/homepage-hospitality-and-logo`.

- [x] Check every venue feature the page will claim against the code (claims table in the spec)
- [x] Header logo larger on phone and desktop, crisp at 3x; tidy with both calls to action; 44px links
      (164x56 phone, 211x72 from md; trial button checked at 8 widths from 320 to 1440)
- [x] Footer logo larger (234x80); the brand mark in the closing band
- [x] Hero headline, intro and points rewritten for venues
- [x] New "Made for the way venues work" section (events, weekly regulars, venue voice, link in bio) with drawn examples
- [x] Venue types moved up; Features trimmed of what the new section covers; one venue FAQ
- [x] Tests updated (`homepage-claims.test.ts` new); lint, typecheck, 3,883 tests in London and UTC, build
- [x] Local production build: screenshots at 375 and 1440, no sideways scroll at 320/375/768/1440
      (homepage, /guides, a guide), axe 0 violations at 375 and 1440 (colour contrast on 262 text nodes)
- [x] Commit, push, PR (claims with proof files, before and after hero wording); no merge, no deploy
- [x] Peter asked for this (29 September 2026); merge and deploy by the main agent

# Facebook Page chooser (2026-09-29)

Spec: `tasks/SPEC-facebook-page-chooser.md`; branch `feat/facebook-page-chooser` (PR #158, approved by Peter 29 September 2026).

- [x] Read-only check of production's oauth_states and social_connections columns, constraints,
      policies and grants; every brand's Facebook and Instagram hold the same pageId
- [x] Selection rules module and tests
- [x] Hand-off store (create, read, claim) and tests
- [x] Token exchange split (user token, Pages with tasks and paging, build connection) and tests
- [x] Shared persistence helpers; `completeOAuthConnect` uses the rules; callback redirects to the chooser
- [x] `choosePageForConnection` with Instagram following a Facebook choice; tests with failing dependencies
- [x] Chooser page, Change Page buttons, success notice; component tests
- [x] Local run (worktree dev server, local Supabase, test owner): chooser listed from the encrypted row,
      no token in the page, a failed Meta check showed its reason with Start again (running it caught the
      server re-render hiding that reason; fixed), used and expired choices, Change Page wrote a forcing
      state and went to Facebook. Local test data removed afterwards.
- [x] lint:ci, typecheck, test:ci and test:utc (3,892 tests each), build with CI's variables; draft
      PR #158, CI green
- [ ] A real multi-Page Facebook login and pick (not possible locally)
- [x] Peter's yes (29 September 2026); the independent review's eight code findings fixed in the same PR
      (spec, "Review fixes"); contrast, focus and the expired-choice clean-up re-checked in the browser
- [x] Merged as #158 and live 29 September 2026 (dpl_91HwgcPgw5rmRzw7ZjgXUDevAxLo)

# Self-serve sign-up PR 6: venue creation (2026-09-28)

Spec: `tasks/SPEC-self-serve-signup.md` §4.4, §4.3 (switch gate), §4.9, §4.10, P10; branch `feat/signup-venue`.

- [x] Read-only check of production's accounts, account_members, brand_profile, self_serve_signups
      constraints, triggers and grants (id has a default now; email not unique; auth_user_id NOT NULL)
- [x] Migration `20260928190000_provision_self_serve_brand.sql` (service role only, invoker, empty
      search_path, takes the sign-up row lock, re-checks under it; refusals write nothing)
- [x] `/signup/venue` page and `createSelfServeVenue`; switch, Preview, session, limiter, email match
- [x] `/no-access` entry (switch on only, writes nothing); operator new-venue email; admin_audit record
- [x] Daily operator email: sign-up alerts, stuck sign-ups, never started (London calendar days)
- [x] Settings email line (P10), owners, behind the switch
- [x] Tests for each failing dependency; grants SQL; behaviour SQL; lock race script (both orders);
      migration applied twice on the local stack; `supabase db lint` clean
- [x] Browser run on the local stack: sign-up link to a brand; switch off mid-journey; /no-access
      start; two tabs plus a double submit gave one brand; lock held (waited 5.5 s); clean-up first
      (no brand, signed out); provisioning database failure (error, alert, retry works); keyboard;
      375 px width. Local test data removed and the function dropped afterwards.
- [ ] ci:verify, PR, CI green
- [ ] Peter's answers to the PR 6 questions; migration to production with his yes, before the app

# Planner post page actions (2026-09-27)

Spec: `tasks/archive/SPEC-planner-post-page-actions.md`.

- [x] Confirm the eight buttons are dead in the running app (local dev server, local Supabase)
- [x] Find the existing actions; `retryPublishJob` ruled out (cannot deliver in production)
- [x] `publishPlannerContentNow` guard (entitlement, state machine) + 17 tests, London and UTC
- [x] Client actions: Cancel (confirm, trash, undo), Publish now / Try again now, Reconnect link
- [x] Remove Save changes, Download copy & image, Regenerate, Try a different angle
- [x] Component tests (10) and a page render test per status (6)
- [x] Re-run the page locally: each button does its job (running the page caught an icon prop that
      cannot cross the server/client boundary; fixed)
- [x] `npm run ci:verify`: lint, typecheck, 2,940 tests in London and UTC; build clean with CI's env
- [x] PR #128 with the dead-button sweep (one more found: `AdPreview.tsx:69`)
- [ ] Peter's yes, then merge and deploy
- [ ] Separate tasks raised: clock-change slot maths (before 25 October), rescheduled drafts
      publishing unapproved, the unusable `retryPublishJob`

# Local rebuild matches production (2026-09-26)

Spec: `tasks/archive/SPEC-local-rebuild-matches-production.md`.

- [x] Read-only catalogue diff of a fresh rebuild against production (`nbkjciurhvkfpcpatbnt`):
      grants, 9 tables in v1 shape on production, 1 production migration missing from the repo
- [x] Restore `20260905053345_revoke_anon_grants_on_secret_bearing_tables.sql` from production history
- [x] Migration `20260926130000_local_rebuild_matches_production.sql` (SHA-256 a710e455...f2bb):
      rebuild fingerprint equals production in every schema category; production dry run: every
      block skips, 0 grant statements
- [x] Verify script passes on the rebuild and fails without the migration; the app's
      `releaseHeldPublishJobs` released a held job through the local API
- [x] `ci:verify` green (2869 tests, both time zones; build clean with CI's placeholder env)
- [x] CI green on PR #121, including migration-check (CLI 2.67.1: both migrations applied, "No schema errors found")
- [ ] Owner approval, then apply the migration to production as a history-only no-op
      (re-run the dry run first; it must still read all false and 0)

# Brand-aware AI copy: business type and description (2026-09-22)

Spec: `tasks/SPEC-brand-business-type.md`. Two stacked PRs; migration before either merges.

- [x] Archive the unused "CheersAI Owner" placeholder brand (owner-approved, audited in admin_audit)
- [x] PR 1: migration `20260922120000_brand_profile_business_type.sql`, verify script, Settings
      fields, save action, loader, tests; migration tested on a scratch Postgres 17 (apply, re-apply,
      verify, rollback, re-apply); `ci:verify` green (2384 tests, both time zones; build clean)
- [x] PR 2: copy and photo-tagging prompts use the business type; Anchor prompts byte-identical
      (20 system-prompt variants diffed against main: identical); live OpenAI sample for Orange
      Jelly wrote as a websites business with no pub wording; `ci:verify` green (2392 tests)
- [x] Apply the migration to production (owner approved 2026-09-22): repo `20260922120000` = prod
      version `20260922124618 brand_profile_business_type`, SHA-256 7e527ecd...8149; verify script
      passed on prod; The Anchor row unchanged; anon sees 0 rows
- [x] PR 1 (#71) squash-merged to main as 7315301e
- [x] PR 2 (#72) squash-merged as 48e172c9; production deploy dpl_8FuDRdnEkeGdyjYT2yBP3BVeFS9Z is Ready
      and aliased to cheers.orangejelly.co.uk; the app's brand_profile selects run clean on prod
      (The Anchor: 10 key phrases, tone 0.8, business type null). Settings UI not clicked through
      live: the in-app browser is not signed in
- [ ] Fill in Orange Jelly's business type and description once the brand exists

# Default event venue per brand (2026-09-22)

Spec: `tasks/SPEC-event-venue-default.md`. PRs #73 (migration + Settings) and #74 (wizard, stacked).

- [x] Migration `20260922140000_posting_defaults_default_event_venue.sql` tested on scratch Postgres 17
      (apply, Anchor-only backfill, re-run keeps edits, verify, rollback, empty database)
- [x] #73 Settings field, save, loader, create-modal data; `ci:verify` green (2389 tests); CI green
- [x] #74 wizard pre-fills from the brand default via `getContentTypeDefaults()`; `ci:verify` green
- [x] Apply the migration to production (owner approved 2026-09-22): repo `20260922140000` = prod
      version `20260922130310 posting_defaults_default_event_venue`, SHA-256 f653c30d...df79; verify
      script passed on prod; The Anchor venue = "The Anchor, Stanwell Moor Village"; anon sees 0 rows
- [x] #73 squash-merged as 7272b3d0
- [ ] Merge #74; verify the deploy

---

# Campaign engagement scoreboard (2026-09-22)

Spec: `tasks/archive/SPEC-campaign-engagement-scoreboard.md`
Plan: `tasks/archive/PLAN-campaign-engagement-scoreboard.md`

- [x] Add and locally verify the additive engagement metric migration.
- [x] Parse Meta reactions, comments and shares without changing booking metrics.
- [x] Persist and map engagement at campaign, ad set and ad levels.
- [x] Add Reach and compact Engagement columns to the scoreboard.
- [x] Run full release verification and prepare the production approval packet.

---

# Feature: evergreen delivery schedule, no Mondays (2026-09-10)

Spec: `tasks/SPEC-evergreen-delivery-schedule.md`. Four stacked PRs; merging deploys.

## Tasks
- [x] PR 1: spec, migration `20260910103048_meta_campaigns_delivery_schedule.sql`, schema doc,
      verify script; applied from scratch on a local database (whole chain), verify passed,
      `supabase db lint` clean for the new column
- [ ] Apply the migration to production (before PR 2 merges), then run the verify script
- [x] PR 2: module, type, Meta client guards, save, publish with read-back and rollback
      (`ci:verify` green: 236 files, 2319 tests, both time zones; build clean)
- [x] PR 3: prompt line, `off_schedule_day` check, save-time re-check
- [x] PR 4: brief form controls and review display

# Fix: Instagram story failed with Meta code 9004 (2026-09-04)

## Problem
The 11:00 BST Instagram story for "Big Sing Friday: Karaoke Night" failed on
attempt 1 of 4 with `9004 / 2207052 Only photo or video can be accepted as media
type`. The banner JPEG and signed URL were valid and Meta never fetched the file,
so this was a transient Meta-side media fetch failure that the worker treated as
permanent.

## Tasks
- [x] Trace the failed job, banner upload, signed URL and edge logs on the live project
- [x] Confirm the rendered banner is a valid 1080x1920 JPEG identical to the Facebook story
- [x] Classify Meta code 9004 as retryable in `meta-error.ts`
- [x] Unit tests for the classifier (`tests/publish-queue-meta-error.test.ts`)
- [x] Worker-level test for the 9004 story retry (`tests/publish-queue.test.ts`)
- [x] Spec written: `tasks/archive/SPEC-instagram-media-fetch-retry.md`
- [x] `npm run ci:verify` green (lint, typecheck, 1971 tests, build)
- [x] Merge PR and deploy `publish-queue` by name (PR #45, v35, 2026-09-04 12:10 BST)
- [x] Re-schedule the missed story (published 2026-09-04 12:55 BST, first attempt)

Full record: `tasks/archive/DONE-2026-09-04-instagram-media-fetch-retry.md`.

## Notes
- The manual retry button will not work for this story: the worker rejects stories
  more than 5 minutes past `scheduled_for`. It needs a new time.
- The deployed `publish-queue` is version 34 from 2026-07-27. The 2026-09-02 domain
  commit also touched the function and has not been deployed yet.

# API connection fixes

- [x] Trace Settings diagnostic and both booking conversion loaders.
- [x] Implement GET-only capability checks and fail closed on unavailable booking evidence.
- [x] Add failure-injection regression tests; 48 targeted tests passed.
- [x] Complete lint, typecheck, full London and UTC tests, clean production build.
- [x] Exercise exact connection helper and review sibling paths again.
- [x] Hand verified local changes to root for coordinated deployment.

## Tournament upload-only artwork
- [x] Replace library selection with direct uploads and current previews.
- [x] Validate and save tournament-owned originals without shared library entries.
- [x] Exercise upload, replacement, errors and library exclusion; run release gates.

Local verification: ci:verify passed (2,098 tests passed, three skipped), 30 focused backend/route tests and eight UI tests passed. Isolated Chromium exercised uploads, replacement, recovery and mobile layout. Production storage writes were not used for tests.

## Terrestrial rugby bookings
- [x] Support owner booking approval separately from detailed screen setup.
- [x] Accept bookings within existing hours with accurate food and partial-coverage wording.
- [ ] Test and deploy website and Cheers compatibility.
- [ ] Apply the approved November fixture decisions and verify live booking entry points without creating bookings.

## Public browser configuration follow-up, 5 September 2026

- [x] Reproduce localhost public link on the production Settings screen.
- [x] Replace dynamic reads for all four affected public variables with literal references so Next.js embeds the configured values.
- [x] Lint, typecheck, production build and both timezone suites passed (2,116 tests each).
- [ ] Verify production Settings after deployment.

No environment values, secrets, database records or feature flag settings changed.

## Nations Sunday menu links

- [x] Match menu destination to the London fixture day and verified food service.
- [x] Cover Sunday during and before games, weekdays and unavailable kitchen service.
- [x] Full ci:verify and UTC suite passed: 2,191 tests passed, 3 skipped in each timezone.
- [ ] Deploy and verify the exact production alias.

## Tournament overlay names and scheduling defaults
- [x] Inspect live schema, existing lead-time controls and generated Nations content.
- [x] Render the tournament name on square and story artwork and test layout.
- [x] Add clear default scheduling controls to tournament creation and settings.
- [x] Run focused tests, lint, types, full London and UTC suites and build. Both zones: 2,207 passed, three skipped.
- [ ] Deploy verified increments, set Nations to 72 hours, verify existing future content through normal generation.

## Conditional late match finishes
- [x] Check current screening, booking and content paths and record the owner policy.
- [x] Add scoped conditional late-finish feed and social wording with tests.
- [x] Verify lint, types, London and UTC tests and build. Both zones: 2,214 passed, three skipped.
- [ ] Deploy compatible website, Cheers and worker; regenerate existing content and check live.

## Story calendar artwork
- [x] Verify live assets and trace the calendar preview mismatch.
- [x] Add regression coverage and use placement-aware asset previews.
- [ ] Run full verification, deploy and check the production create calendar.

---

# Plan: temporal date context in generation prompts, Phase 1 (2026-09-09)

Spec: `tasks/archive/SPEC-temporal-date-context-in-prompts.md`
Review: `tasks/archive/REVIEW-temporal-date-context-in-prompts.md`
Decisions: D1 approved but deferred to Phase 2, D2 anchor only, D3 warn first, D4 delete the legacy route.

Phase 1 only. No house-style change. Validation changes only ever lift a block, never add one.

## Order of work

Each step is independently verifiable. Run lint, typecheck and the affected tests after each group, and `npm run ci:verify` plus `npm run test:utc` at the end.

### A. Shared temporal facts (the foundation everything else consumes)
- [x] A1. Add `resolveEffectivePublishAt({ scheduledAt, referenceAt })` to `src/lib/create/temporal-context.ts`, returning `{ kind: 'scheduled' | 'now' | 'invalid', at: DateTime | null }`. Valid `scheduledAt` wins, absent falls back to `referenceAt`, `referenceAt` defaults to `DateTime.now()` in `DEFAULT_TIMEZONE`, invalid is its own state.
- [x] A2. Add `referenceAt` to `buildGenerationTemporalContext` and route it through `describeEventTimingCue` and `describePromotionTimingCue`, which now always receive a resolved instant.
- [x] A3. Delete the null-schedule branches (`temporal-context.ts:84`, `:161`) that cause the post-now bug. Invalid schedule returns `{}`.
- [x] A4. `formatDayMonth` uses `formatEventDateLong` so instructions read "Saturday 19th September".
- [x] A5. Unit tests for A1 to A4 with an injected clock, including the invalid-schedule case.

### B. One timing block in the prompt
- [x] B1. Add `buildTimingBlock(facts)` to `src/lib/ai/prompts.ts`: publish line, event or promotion line, the day gap in words, the required absolute-date form, and the forbidden relative vocabulary derived from the same gap banding as `getProximityLabel`.
- [x] B2. `buildUserPrompt` always emits the publish line, every content type, including post-now.
- [x] B3. Remove the raw ISO `Event date: ${brief.eventDate}` line and the `Timing label:` enum line. Keep the `proximityLabel` exclusion and its regression test untouched.
- [x] B4. Strip date and countdown vocabulary from `buildTemporalInstructions`; it keeps narrative purpose only.
- [x] B5. Ordinals in the remaining `prompts.ts` formatters (`formatDate`, `formatDateTime`, the `scheduledAt` line).
- [x] B6. Prompt tests: publish line present for every content type, no ISO date, no `Timing label:`, forbidden list never contradicts an instruction elsewhere in the same prompt.

### C. Move clock resolution server-side
- [x] C1. `generateContent` and `regenerateWithModifier` compute the temporal context server-side from `brief` plus `context.scheduledAt`, instead of trusting the client's spread.
- [x] C2. `generate-step.tsx` stops calling `buildGenerationTemporalContext` for generation. It keeps `getCreatePreviewBannerLabel` for the preview overlay.
- [x] C3. Persist the resolved effective instant in `ai_generation_params.generationContext` so Phase 3 has something to build on. Not consumed yet.
- [x] C4. Action tests with a frozen clock: post-now for an event 11 days out must not describe the event as happening today, tonight or now.

### D. Stop the destructive normaliser
- [x] D1. `normalizeDayNames`: two or more different weekdays leaves copy untouched; no reference date leaves copy untouched; a single contradicting weekday is no longer silently rewritten.
- [x] D2. Tests: "Join us Saturday. Sunday roast follows." survives; missing reference date leaves copy alone; correct single weekday still untouched.

### E. Stop the lint blocking legitimate copy
- [x] E1. `validateDayNames` checks against a set of legitimate dates (event start, publish date, promotion start and end) and stops failing on two different weekdays.
- [x] E2. Give the day-name issue a message that names the offending day. The generic `lint_failed` preflight message is untouched: day_name_mismatch is now advisory, so it never reaches preflight.
- [x] E3. Tests: two legitimate weekdays pass, weekly-recurring wording passes, a weekday matching nothing still fails.

### F. Remove the orphaned v1 path
- [x] F1. Delete `src/app/api/create/generate-stream/route.ts` and `tests/api/generate-stream-route.test.ts`.
- [x] F2. Trace what in `src/lib/create/service.ts` is now unreachable, including the duplicate `describeEventTimingCue`, and remove only that. Anything still referenced stays.
- [x] F3. Confirm no other caller broke.

### G. Gates
- [x] G1. Add `test:utc` to `ci:verify` and to `.github/workflows/ci.yml`.
- [x] G2. DST cases for the today/tonight/tomorrow/this-weekday bands either side of 29 March and 25 October.
- [x] G3. `npm run ci:verify` green.
- [x] G4. `npm run test:utc` green.

## Assumptions
- Post-now means "publishes at approximately the moment of generation". Using generation time as the reference is correct to within the seconds it takes to save.
- `getProximityLabel` banding is the single source of truth for which relative words are legitimate at a given gap. Phase 1 consumes it, never changes it.
- Removing a blocking condition cannot break an already-scheduled post.

## Results

All Phase 1 items complete. `npm run ci:verify` exits 0: lint (0 warnings), typecheck, 1961 tests under Europe/London, 1961 tests under UTC, build successful.

Verified behaviour changes, measured by running the real functions:

| Case | Before | After |
|---|---|---|
| Event 11 days out, "post now" | "Use live, present-tense wording such as today, tonight, or happening now" | "The event is on Saturday 19th September at 7pm, 11 days after this post publishes" plus an explicit ban on today/tonight/tomorrow |
| Noon event, posted 07:00 same day | permitted "tonight" | permits "today", bans "tonight" |
| Unparseable schedule | became "happening now" | no temporal claim at all |
| Instant post, "post now" | no date in the prompt at all | "This post publishes immediately, today, Tuesday 8th September at 3:40pm." |
| "Join us Saturday. Sunday roast follows." | published as "Join us . roast follows." | unchanged |
| "Live music Saturday", scheduled Tuesday | rewritten to "Live music Tuesday" | unchanged |
| Copy naming two legitimate weekdays | blocked approval | reported, does not block |
| Weekly recurring "this Wednesday" published Monday | blocked approval | passes |

Two decisions changed during implementation, both recorded in the spec:

1. The normaliser keeps correcting a single contradicting weekday. Dropping it would have pushed that copy into the lint and created a new block, breaking the "only ever removes blocks" property.
2. `day_name_mismatch` became advisory rather than merely set-based. A set of dates cannot tell that a Sunday roast mentioned in a Saturday event post is legitimate, so the set alone still reported it and would still have blocked.

Deferred, unchanged from the spec: Phase 2 (natural relative wording, approved but needs its own vocabulary table) and Phase 3 (drift detection, blocked on a per-body provenance contract that does not exist yet).

Not done, deliberately: `buildInstantPostPrompt` and `postProcessGeneratedCopy` are now unused by application code but kept, because their helpers are interleaved with live v2 code and an integration test still exercises the former.

---

# Plan: temporal date context, Phase 2 (2026-09-09)

Natural relative wording in captions. Approved as D1 in `tasks/archive/SPEC-temporal-date-context-in-prompts.md`, delivered as section 8 of that spec. Builds on Phase 1 (branch `fix/temporal-date-context-phase-1`, PR #56, unmerged).

- [x] Vocabulary read off the overlay label itself, so caption and image agree by construction rather than by a rule
- [x] Fallback to the day gap for 0 to 6 days when no label maps; conservative beyond that rather than duplicating the week arithmetic a third time
- [x] Promotions take their wording from the deadline, not the overlay's start label (review R08)
- [x] Banded date requirement: optional inside the week, mandatory from "next <weekday>" out
- [x] House rule rewritten: relative wording allowed, "this Friday, 17th July" allowed, "this Friday 17th July" still banned
- [x] `normaliseEventDatePhrasing` reconciles instead of stripping, and is idempotent
- [x] `allowedRelativeWording` threaded from the server action into post-processing
- [x] Tests: vocabulary table across the gap range, structural overlay agreement, reconciliation, idempotency, promotion start-versus-end
- [x] `npm run ci:verify` green: 2205 tests under Europe/London, 2205 under UTC

## Results

The caption may now say what the image says. At five days out the image reads `THIS SATURDAY` and the caption may too, where before it was forced to "Saturday 19th September" and any "this Saturday" the model produced was deleted.

Verified vocabulary, event on Saturday 19 September at 7pm:

| Post publishes | Overlay | Caption may say | Date required |
|---|---|---|---|
| 19 Sep 07:00 | `TONIGHT` | "tonight" | no |
| 18 Sep | `TOMORROW NIGHT` | "tomorrow" | no |
| 17 Sep | `THIS SATURDAY` | "this Saturday" | no |
| 13 Sep | `THIS SATURDAY` | "this Saturday" | no |
| 12 Sep | `NEXT SATURDAY` | "next Saturday" | yes |
| 30 Aug | `SATURDAY 19TH SEPTEMBER` | nothing relative | yes |
| 20 Sep (past) | none | nothing relative | yes |

Reconciliation, event Friday 17th July, "this Friday" permitted:

| Model wrote | Result |
|---|---|
| "Join us this Friday" | unchanged |
| "Next Friday we are hosting" | "This Friday we are hosting" |
| "this Friday 17th July" | "Friday 17th July" |
| "this Friday, 17 July" | "this Friday, 17th July" |
| "every Friday" | unchanged |

Not done, deliberately: no lint rule for "relative form used without the date". `day_name_mismatch` is already an unsurfaced advisory, so a second one would be code without a consumer, and the reconciler already prevents the dangerous case.

---

# Plan: temporal date context, Phase 3 (2026-09-09)

Reschedule drift warning. Decision D3, warn first. Delivered as section 9 of `tasks/archive/SPEC-temporal-date-context-in-prompts.md`. Stacked on Phase 2.

- [x] Establish whether a per-body provenance contract is needed. It is not: wording relative to publication never goes stale, only wording about a fixed subject can, so the check needs the brief (already on every row) and the proposed instant
- [x] Pure evaluator `evaluateTemporalDrift`, reporting only wording the new time makes false
- [x] "Book today" and similar reader-facing calls to action excluded, they stay true whenever the post goes out
- [x] `evaluated: false` kept distinct from `stale: false`, so an unreadable body is never reported as checked and fine
- [x] Wired into `updatePlannerContentSchedule`, evaluated against the reserved slot rather than the requested time
- [x] Wired into `retryPublishJob`, evaluated against now
- [x] Surfaced in the post drawer, the schedule form and the retry button; warns, never blocks
- [x] Tests: 13 evaluator cases, 4 action-wiring cases including a failed read
- [x] `npm run ci:verify` green: 2222 tests under Europe/London, 2222 under UTC

## Results

Moving a Friday event post from Thursday to Monday now says so, instead of silently publishing a caption reading "tomorrow" under an image strip reading THIS FRIDAY.

| Copy | Move | Result |
|---|---|---|
| "Quiz night is tomorrow" | Fri 18th to Mon 14th | warns, names "tomorrow" |
| "Quiz night is tomorrow" | Fri 18th, an hour later | silent |
| "lands on Saturday 19th September" | any | silent |
| "Book your table today" | any | silent |
| "Quiz night is today" | off the event day | warns |
| instant post, no event date | any | not evaluated |

Not done, deliberately: automatic retries and delayed queue delivery (background paths with no audience for a UI warning, they need an alert and a decision about holding delivery); tournament publish-now; one-click regeneration (a whole journey, not a button); a severity system in preflight.

Verification limit: the toast and the retry-button line were not exercised in a browser. The planner is behind login and no test credentials were used. Typecheck, lint and a clean dev-server compile are the only evidence for the rendering itself.
