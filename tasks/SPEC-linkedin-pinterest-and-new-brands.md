# SPEC: LinkedIn, Pinterest and two more brands

Status: approved by Peter, 22 December 2026 ("Approve the spec"). Change made at approval: the `platform_send_jobs` table is created in Piece 4 with the sender, when its shape is known, not in Piece 2.

## Why

Peter wants CheersAI to publish for three of his own brands (Peter, 22 December 2026, in chat):

- Plan and Organise: Pinterest, Facebook, Instagram.
- The Anchor: Facebook and Instagram only, as now.
- Orange Jelly: Facebook, Instagram, LinkedIn.

Today the app publishes to Facebook and Instagram only, and its wording assumes a pub.

## Decisions (Peter, 22 December 2026, in chat)

- D1. LinkedIn posts go to the Orange Jelly company page, not Peter's personal profile ("Company page").
- D2. TikTok is left out for now ("let's leave TikTok out for now"). TikTok's content sharing guidelines say an app must be "intended for a wide audience" and list a tool for uploading to your own accounts as not acceptable; unaudited apps can only post privately; the app has no video support.
- D3. Both LinkedIn and Pinterest are needed ("Both, they're both needed").
- D4. The Anchor's page was disconnected from the Orange Jelly brand ("Yes"), with the condition that nothing scheduled for The Anchor is affected. Done 22 December 2026 through the app's own Disconnect button: both Orange Jelly rows are `needs_action` with no stored token; The Anchor's three connections and its 48 queued jobs were unchanged.

## What exists today (checked 22 December 2026)

Brands in production (`accounts`): The Anchor (live, 1,720 content items), Orange Jelly (created 22 September 2026, comped, no content, no member row, brand profile "websites and applications company"), Cheers Test Venue, and an archived owner row. Plan and Organise does not exist. `self_serve_signup` and `billing_enforcement` are both off.

Social accounts seen in Peter's signed-in browser:

- Facebook pages he manages: The Anchor, Cheers Test Venue, Orange Jelly. No Plan and Organise page.
- LinkedIn: an Orange Jelly company page (id 147119750) that he administers, 8 followers, already posting by hand.
- Pinterest: the signed-in account is a personal one (it offers "Convert to a business account"), and Pinterest's developer site says a business account is needed before a developer account can be made.
- Instagram: only The Anchor's account was visible. Whether Orange Jelly or Plan and Organise have Instagram business accounts is not known.

How publishing really runs: production's `publish_jobs` has no `platform` column, so the every-minute scheduler hands every job to the Supabase edge function `publish-queue` (`src/app/api/cron/publish-scheduler/route.ts:24-64`). That worker knows Facebook and Instagram only, and marks any other scheduled content as failed (`supabase/functions/publish-queue/worker.ts:154`, `:690-694`, `:1765-1789`). The newer QStash path and its adapters (`src/lib/publishing/handler.ts`, `src/lib/providers/`) are not used by any live post, and their status names do not match production's. Google posts are sent by their own cron from their own table (`src/lib/google-posts/`).

Other facts that shape the work:

- Three database rules list the allowed platforms: `content_items_platform_check`, `social_connections_provider_check`, `oauth_states_provider_check` (each `facebook`, `instagram`, `gbp`).
- `Platform` is `'facebook' | 'instagram'` (`src/types/content.ts:13`) and those two values are repeated by hand in about 45 source files and 55 test files (estimate from a search).
- Sign-in code is Meta only (`src/lib/connections/oauth.ts:42-50`, `token-exchange.ts`). Only Google has token refresh (`src/lib/connections/google-token.ts`).
- Platforms are global; there is no per-brand platform switch. Per-brand switches exist for other features (`paid_ads_enabled`, `tournaments_enabled`, `management_import_enabled`, `google_posts_enabled`).
- The quick-post prompt always writes as "a single-owner British pub team" (`src/lib/ai/prompts.ts:40`); pillars and booking rules default to food, quiz and bingo.
- Images only (`src/features/library/media-upload-panel.tsx:277`). Sizes made in the browser: 1080 x 1350, 1080 x 1920, 1920 x 1080. No 2:3 size for Pinterest.

## Platform rules (from each platform's own developer pages, read 22 December 2026)

LinkedIn

- Company page posts use the Posts API with the `w_organization_social` scope; the signed-in member must be an admin of the page. The product is the Community Management API, a vetted product with a Development tier ("Initial approval with limited API call volume", 500 requests per app and 100 per member) and a Standard tier that needs a screencast of each use case.
- Access tokens last 60 days. Refresh tokens (one year) are documented for approved Marketing Developer Platform partners; the pages do not say whether a Community Management app gets them. Build for both: refresh when a refresh token is given, otherwise warn before day 60 and ask for a reconnect.
- Posts: text, single image (uploaded first), several images, article link with our own title and thumbnail. No scheduling in the API; our scheduler sends at the time.
- Not verified: the text length limit, image limits, how long approval takes, whether Development tier volume is enough on its own (it looks ample for one page).

Pinterest

- API v5 `POST /pins`. Fields seen on the reference page: `board_id`, `title`, `description`, `link`, `alt_text`, `media_source` (for example `image_base64`), `board_section_id`, `ai_disclosures`. Scopes: `boards:read`, `boards:write`, `pins:read`, `pins:write`.
- Access tiers: Trial access creates pins that "are visible only to you". Standard access is needed for public pins and needs a demo video that shows the sign-in flow, a use case and a privacy policy link.
- Tokens: access token 30 days; the "continuous refresh token" lasts 60 days and can be renewed without limit if refreshed in time. A daily refresh job is therefore required, or a brand that pauses for two months loses its connection.
- Not verified: title and description length limits, image size limits, how long Standard approval takes.

Cost: not verified for either platform; neither page read mentioned a charge.

## Design

1. LinkedIn and Pinterest become real platform values. A LinkedIn post or a pin is its own content item with its own wording, image and time, like Facebook and Instagram, so the create wizard, planner and library treat it the same way. The Google route (a copy made from the Facebook post) does not fit: Plan and Organise's pins need their own title, link and tall image.
2. Each brand only sees its own platforms. Two new super-admin switches on `accounts`, `linkedin_enabled` and `pinterest_enabled`, default off, set with the existing `setBrandFeature` screen. The Anchor never sees either.
3. The live publish worker is not taught the new platforms. It gets one small change, in `ensureJobsForScheduledContent`: it skips LinkedIn and Pinterest content, where today it would mark it failed. Facebook and Instagram code in the worker is not touched.
4. A new sender in the Next.js app sends LinkedIn and Pinterest posts, run by a new every-minute cron, built on the Google sender's proven mechanics (claim before sending, backoff, one token per run, refresh on 401) and on the existing adapter interface (`src/lib/providers/types.ts`). It has its own queue table (`platform_send_jobs`, one row per content item, `account_id`-scoped, with RLS and explicit grants) and never writes a `publish_jobs` row for these platforms. That matters because the worker takes its 20 due jobs from `publish_jobs` with no platform filter and resets any job stuck for 15 minutes (`worker.ts:589-609`): sharing the table would let new-platform jobs crowd out or be re-sent by the worker. With a separate table, The Anchor's queue never contains anything new. The cost is that the planner's status, the retry screen and the hourly failure email each learn to read the second table, as they did for Google. The sender applies the billing hold and writes the publish audit log.
5. Token refresh lives in the app, beside Google's: refresh on use, plus a daily job that renews any LinkedIn or Pinterest token that is within 14 days of expiry. The expiry warning cron learns the two new names.
6. Wording becomes brand-aware: the quick-post prompt, default pillars and booking-line rules use the brand's business type, and only fall back to pub wording when the brand is a hospitality venue. LinkedIn and Pinterest get their own copy rules (length, hashtags, link handling), fed by the same per-platform prompt structure.
7. Pinterest needs three new inputs per pin: a board (picked at connection time as the default, changeable per pin), a title and a destination link. It also needs a 2:3 image size (1000 x 1500) made in the browser with the others.

Why not the other two routes: adding the platforms to the edge function puts new sign-in and refresh code inside the 2,149-line worker that carries every Anchor post, written a second time because that function cannot share code with the app. Moving production to the newer path first is a publishing cutover for The Anchor with a status-name change and four features to port; it is worth doing one day, but not as a precondition here.

## Pieces (each ships on its own, in this order)

### Piece 0: first-level access, started by Peter now

Both platforms gate even test use behind an application, and Pieces 3 and 5 cannot be tested without it: LinkedIn's Community Management API Development tier is itself "initial approval", and Pinterest's developer account needs a business account and gives Trial access first. These are the first two items under "Only Peter can do".

### Piece 1: brands and brand-aware wording

Code shipped 22 December 2026 in PR #258 (deployment `dpl_jRmCDvH7aLNFvnCuMG5aUCJJpRsn`).

- Prompts, pillars and booking-line rules read the brand's business type (design point 6). Tests prove The Anchor's prompts are unchanged, character for character.
- Data, through the admin screen: create Plan and Organise (comped, business type set), add Peter as owner of Plan and Organise and of Orange Jelly, fill both brand profiles (voice, banned words, hashtags).
- Orange Jelly: reconnect Facebook and choose the Orange Jelly page. The old rows still hold The Anchor's page id and name with no token, so the check is that the page id changes.

### Piece 2: foundations, invisible until switched on

First half (migration, switches, worker skip) shipped 22 December 2026 in PR #257: migration recorded as `20261222112813`, deployment `dpl_GbgYT4sZsVcEcU2uxGsQtxUbguT9`, `publish-queue` edge function version 51.

- Migration: widen the three platform rules to add `linkedin` and `pinterest`; add `accounts.linkedin_enabled` and `accounts.pinterest_enabled` (boolean, default false). Additive only.
- Worker: skip the two new platforms in `ensureJobsForScheduledContent`. Deployed and verified on The Anchor's next post before any new-platform content can exist. The app's enqueue step (`src/lib/publishing/queue.ts`) writes to `platform_send_jobs`, never `publish_jobs`, for these platforms.
- Types and constants: `Platform` gains the two values; every list keyed on platform is driven from one place, filtered by the brand's switches.

Second half (one platform registry, ContentItem guards) shipped 22 December 2026 in PR #259 (deployment `dpl_5bAfHBkmq5eBUm3nuwvQyawuaJJW`).

### Piece 3: LinkedIn connection

- Sign-in with LinkedIn, organisation picker (pages the member administers), tokens in the token vault, refresh or 60-day warning, connection card, disconnect.

Built 22 December 2026, not yet tried against live LinkedIn. Decisions:

- Scopes asked for: `w_organization_social` and `rw_organization_admin`, nothing else.
- One administered page connects straight away; several are offered on `/connections/choose-organisation`.
- There is no refresh cron. A token is refreshed when used, if LinkedIn gave a refresh token; otherwise the connection is marked for reconnection, and the expiry email warns 7 days ahead.
- `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` are optional: without them the card says LinkedIn is not set up.

### Piece 4: LinkedIn publishing

- Sender cron and LinkedIn adapter: text, one image, several images, link post. Copy rules, wizard, planner tile, badges, failure messages.
- Filter LinkedIn and Pinterest out of the worker's scheduled-content query (it takes 50 unordered rows) before any such content can be scheduled.

Built 22 December 2026, not yet tried against live LinkedIn. The worker's scheduled-content query filter (second bullet) is still to ship as its own change: the worker drops these rows only after reading them. No brand is switched on until it has. Decisions from the pre-merge check (22 December 2026): only a 429 on the create call is retried (409, any 5xx and timeouts are unconfirmed); a LinkedIn post with no words is refused when scheduled, at preflight and by the sender; a post being sent cannot be deleted or cancelled, and a sent or unconfirmed one cannot be cancelled; the owner is also warned 7 days before the LinkedIn refresh token runs out. Decisions:

- LinkedIn copy is a separate AI call with its own prompt and reply shape, so Facebook and Instagram prompts are unchanged. Aim 1,300 characters, limit 3,000, at most 5 hashtags, links allowed. The Facebook call-to-action link is reused.
- LinkedIn is not preselected in the wizard, has no stories and takes images only (up to 20; JPG, PNG or GIF). It is sent the upload's landscape frame for a wide photo and the 4:5 frame otherwise. No banner is drawn on it.
- An unconfirmed send is repeated only by the Retry button, which asks the owner to check the page first. Saving a new time never repeats it.
- The sender does not wait for LinkedIn to finish processing an uploaded image before posting.

### Piece 5: Pinterest connection

- Sign-in with Pinterest, board picker, tokens in the vault, daily refresh job, connection card, disconnect.

Built 22 December 2026, not yet tried against live Pinterest. Decisions:

- Scopes asked for: `boards:read`, `pins:read`, `pins:write` and `user_accounts:read`.
- One board is connected straight away; several are offered on `/connections/choose-board`. An account with no board saves nothing and says to make one first. "Change board" signs in again.
- A sign-in without a refresh token is refused. `/api/cron/refresh-platform-tokens` renews tokens daily, including for brands since switched off, and the expiry email warns 7 days before the refresh token runs out.
- Disconnect clears our keys and keeps the row. It does not revoke access at Pinterest.
- `PINTEREST_CLIENT_ID` and `PINTEREST_CLIENT_SECRET` are optional: without them the card says Pinterest is not set up. `PINTEREST_API_BASE_URL` exists in case Trial access writes must use the sandbox host.

### Piece 6: Pinterest publishing

- Pinterest adapter: image pin with board, title, description, link and alt text. 2:3 image size. Wizard fields for title, link and board.

Built 22 December 2026, not yet tried against live Pinterest. Pins made with Trial access are visible only to the account owner until Standard access is approved. Decisions:

- The 2:3 size (1000 x 1500) is the whole image over a blurred, darkened copy of itself, as for stories, so designed graphics are not cut at the sides. It is made and recorded only for a brand with Pinterest switched on, and a failed pin size never loses the other sizes; other brands' uploads are unchanged. An older upload has no such size and is sent the tallest it has: the story frame first, which is taller than 2:3 and which Pinterest may trim in the feed, then the 4:5 frame.
- A pin needs exactly one image, also when Facebook or Instagram are selected with it, and has no story and no banner.
- The destination link is https and required. It starts as the post's link, else the brand's website. The board starts as the connection's default.
- The description is a separate AI call: under 500 characters (limit 800), a title under 100, at most 3 hashtags.
- Title, link, board and alt text are stored in the variant's `preview_data` when the post is scheduled. Editing the post afterwards changes the wording and image, not these four. Signing in to a different Pinterest account leaves old board ids on pins already scheduled, which Pinterest will refuse.
- Scheduling now asks for story media only when a Facebook or Instagram story will really be made, and checks the LinkedIn and Pinterest media rules before writing anything.

### Piece 7: the upgrades

- Record the demo videos from the working connection screens and apply for Pinterest Standard access and, if Development tier proves too small, LinkedIn Standard tier. Until Pinterest approves, pins stay visible only to the account owner.

## Corrections found while building (22 December 2026)

Decisions taken while building the shared sender, where the design above assumed something that is not so:

- The Google sender has no billing hold and writes no audit log, and it does not use `PublishingAdapter`. The new sender has its own small sender interface (`src/lib/platform-send/senders.ts`) and applies the publish worker's billing hold rule itself.
- There is no Google token refresh cron: Google tokens are refreshed when used.
- The hourly failure email reads `publish_jobs` only. Google raises its alerts into `notifications`, and the new sender does the same.
- The sender creates its own jobs from scheduled content, as the publish worker and the Google create phase do, so the scheduling code (`src/lib/publishing/queue.ts`) needs no enqueue step.

## Out of scope

TikTok, video, analytics for the two new platforms (the planner shows sent or failed, no reach figures), paid ads on them, link in bio, tournaments, Google posts, retiring the legacy publish worker, self-serve sign-up for non-hospitality brands.

## Risks and how each is held

- The Anchor's publishing. The only change on its path is the worker's skip in `ensureJobsForScheduledContent`; `publish_jobs` never holds a new-platform row. Held by: unit tests that Facebook and Instagram selection is unchanged, deploy outside a posting minute, and a check that the next Anchor post goes out.
- Own-brand use. TikTok refuses tools that post only to the developer's own accounts. Neither LinkedIn's nor Pinterest's pages were found to say the same, but LinkedIn describes its product as managing pages "for clients", and this was not confirmed either way. CheersAI is a product offered to venues, which is the honest description on both forms.
- Approval refused or slow. Pinterest Standard and LinkedIn access are the platforms' decisions. Held by: building connection first so the videos can be made early; LinkedIn Development tier may be enough by itself.
- A token that quietly dies. Held by: daily refresh, a warning 7 days ahead through the existing cron, and `needs_action` on refusal.
- A post on the wrong brand's page. Held by: per-brand switches, and every query scoped by `account_id` as the tenancy rule requires.

## Rollback

Switch the brand's platform switch off: the platform disappears from that brand and nothing new is queued. The widened rules, the two columns, the empty queue table and the worker's skip are harmless when unused and stay. Each piece is a separate PR and reverts on its own.

## Only Peter can do

- Create or convert a Pinterest business account for Plan and Organise, then a Pinterest developer account and app (it asks him to agree to the developer terms).
- Create a LinkedIn developer app linked to the Orange Jelly company page and request the Community Management API.
- Create a Facebook page and an Instagram business account for Plan and Organise, and an Instagram business account for Orange Jelly if none exists.
- Put the LinkedIn and Pinterest app keys into Vercel (Production and Preview).

## Assumptions

- Development tier on LinkedIn allows real, public company page posts at low volume. To be proved in Piece 3 before Piece 4 starts.
- Pinterest's field and length limits match the current reference page; confirmed against a live call in Piece 5.
- Cheers' own privacy page (`/privacy`) is acceptable as the privacy policy both applications ask for, once it names LinkedIn and Pinterest.
