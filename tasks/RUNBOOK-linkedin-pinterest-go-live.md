# Handover: LinkedIn and Pinterest publishing, picking up after approval

Written 23 December 2026. The design and its decisions are in `tasks/SPEC-linkedin-pinterest-and-new-brands.md`; this file is the state of play and the steps left.

## In one paragraph

Cheers can now send posts to a LinkedIn company page and pins to Pinterest. All the code is live. LinkedIn is switched on for Orange Jelly and Pinterest for Plan and Organise, and for no other brand. Neither brand can connect yet, because both platforms are still reviewing our developer apps. Once each approves, the remaining work is: connect, send one real test, delete it, and report. Nothing in this work changes how The Anchor posts to Facebook, Instagram or Google.

## Where things stand

| Item | State on 23 December 2026 |
|---|---|
| Code | Live. Production deployment `dpl_6hf9o1V1KibKZGQucZW6RHFEuZYU`, commit `0a86ea48`. |
| Pull requests | #262 LinkedIn, #263 Pinterest, #264 three safeguards, #265 Create wizard fixes. All merged. |
| Publish worker (`publish-queue` edge function) | Version 52. It now ignores LinkedIn and Pinterest items. |
| Database | Table `platform_send_jobs` exists and is empty. No migration waiting. |
| Switches | `accounts.linkedin_enabled` is true for Orange Jelly only. `accounts.pinterest_enabled` is true for Plan and Organise only. |
| LinkedIn keys in Vercel | Added by Peter (Production). The secret is unproven: LinkedIn refuses sign-in before the secret is used. |
| Pinterest keys in Vercel | Not added. Pinterest has not released them for use yet. |
| LinkedIn app | "CheersAI", app id 266890697, linked to the Orange Jelly company page. Community Management API, Development tier, requested 22 December 2026. |
| Pinterest app | "Orange Jelly CheersAI", app id 1660192. Trial access pending. Its settings are locked until approval. |
| Real test post and pin | Not sent. |

Brand ids: Orange Jelly `49d44b7d-29ac-4ea8-8b12-578158f18fe6`, Plan and Organise `ed8f9954-b18d-4e1f-b088-ce1b2014bec3`, The Anchor `91fda684-2801-4abb-980e-f42cec017cef`. Supabase project `nbkjciurhvkfpcpatbnt`. Vercel project `oj-cheersai2-0`.

## What we are waiting for

1. **LinkedIn.** An email from Microsoft Vetting Services goes to Peter's Orange Jelly address. Peter answers it. Approval then shows on the app's Products page.
2. **Pinterest.** Trial access approval shows on the app's page in the Pinterest developer site.

## Rules that must be kept

- **LinkedIn access was requested for Orange Jelly's own pages only** (form answer: Direct Advertiser, page management). Do not connect any other organisation's LinkedIn page under this app. Wider use needs a new decision from Peter and probably a new application.
- **A rejected LinkedIn app cannot apply again.** Read every form page fully before pressing Next or Submit.
- **Only Peter handles secrets.** He pastes keys into Vercel himself. Nobody reads, copies or types a client secret on his behalf.
- **The test wording is fixed:** "Testing our new publishing tool. Please ignore." One post to the Orange Jelly LinkedIn page, one pin to Plan and Organise, each deleted straight after. Peter approved exactly this.
- **Check the active brand before every brand action in Cheers,** and switch back to The Anchor afterwards.
- LinkedIn and Pinterest items never get a `publish_jobs` row. They are sent by the `platform-send` cron from `platform_send_jobs`.

## Steps when LinkedIn approves

1. Peter confirms the approval.
2. In Cheers, switch to Orange Jelly, open Connections, press Connect on the LinkedIn card and sign in. Choose the Orange Jelly company page.
   - If LinkedIn shows its own "something went wrong" page and bounces back, Cheers shows no message. Look at the newest `oauth_states` row for the brand: `invalid_scope_error` there means the approval has not reached the app yet. Wait and retry.
   - If sign-in works but Cheers reports a token error, the secret in Vercel is wrong. Peter re-pastes `LINKEDIN_CLIENT_SECRET` and redeploys.
3. Check: a `social_connections` row with provider `linkedin` and status `active` for Orange Jelly.
4. In Create, make an Instant Post with only LinkedIn ticked, using the test wording. Edit the generated copy so it says exactly the test wording, then post.
5. Check: one `platform_send_jobs` row reaches state `sent` within a couple of minutes, and the post is visible on the Orange Jelly LinkedIn page.
6. Delete the post on LinkedIn. Delete the content item in the planner.
7. Check whether LinkedIn issued a refresh token (the spec's open assumption for Development tier). If it did not, the connection is marked for reconnecting each time its access token runs out; record how long the token lasts and what was found in the spec.

## Steps when Pinterest approves

1. Peter adds `PINTEREST_CLIENT_ID` and `PINTEREST_CLIENT_SECRET` in Vercel (Production) and redeploys.
2. Check the keys took: the Pinterest card for Plan and Organise should now offer Connect. Today it says "Pinterest posting is not set up."
3. On the Pinterest app, add the return address: `https://cheers.orangejelly.co.uk/api/oauth/pinterest/callback`.
4. In Cheers, switch to Plan and Organise, open Connections, press Connect on the Pinterest card, sign in and pick a board.
5. Send one test pin with the test wording and an image.
6. **Known unknown:** Pinterest's pages do not say whether an app on Trial access must send to its sandbox host. If the test pin is refused on the normal host, set `PINTEREST_API_BASE_URL` to `https://api-sandbox.pinterest.com/v5` in Vercel, redeploy, reconnect (sandbox and production tokens are not interchangeable) and try again. Record the answer in the spec.
7. Check the `platform_send_jobs` row reaches state `sent` and holds the pin id Pinterest returned. On Trial access the pin may not appear on the public profile, so go by the job row and the signed-in owner's own view. Delete the pin and the content item.
8. On Trial access a pin is visible only to the account owner. Public pins need Pinterest Standard access, which needs a demo video of the working connection (spec, Piece 7).

## How to check it is healthy

- `/api/cron/platform-send` runs every minute and `/api/cron/refresh-platform-tokens` daily (see `vercel.json`).
- Failures raise a row in `notifications`, not the hourly failure email.
- The Anchor: the planner should still show its scheduled Facebook, Instagram and Google posts, and `platform_send_jobs` should hold no Anchor rows.

## Rollback

- **A platform misbehaves:** switch the brand's switch off in Admin. The platform disappears for that brand and nothing new is queued.
- **The publish worker misbehaves for The Anchor:** redeploy `publish-queue` from the commit before `d545b1c3`.
- Each pull request reverts on its own, except #264: its worker change also needs `publish-queue` redeployed after the revert.

## Things to know

- Worker version 52 was deployed on the evening of 22 December 2026. The Anchor's 11:00 posts on 23 December 2026 are its first real run; confirm they went out before relying on it.
- The two switches were set directly in the database, so the admin history has no `set_brand_feature` entry for them.
- With a switch on and no connection, Cheers refuses to schedule and says "Connect LinkedIn before scheduling this post." (or the Pinterest wording). This was seen live for LinkedIn "Post now"; the scheduled route is covered by tests only.
- PR #265 also fixed two older faults that affected every brand: "Post now" instant posts could not be sent from Create, and scheduled instant posts failed with "Invalid ISO datetime".

## Known gaps, not yet built

- Calendar fill cannot move a slot that holds a LinkedIn or Pinterest post.
- A pin's title, link and board cannot be edited after scheduling.
- Planner tiles show an uncertain or held send as "scheduled".
- "Change board" on Pinterest means signing in again.
- Cheers shows no message when LinkedIn refuses sign-in and bounces back.
- `scheduleContent` in `src/app/actions/content.ts` has no callers and no platform check; it should be deleted in its own change.
- The privacy page names LinkedIn and Pinterest, but its "last updated" date and version were not bumped, and it does not mention Google Business Profile.

## Only Peter can do

- Answer the Microsoft Vetting Services email.
- Add the Pinterest keys in Vercel once Pinterest approves.
- Reconnect Orange Jelly's Facebook and Instagram to the Orange Jelly page. They currently show "Needs Action" and point at The Anchor's page.
- Create a Facebook page and an Instagram business account for Plan and Organise.
- Supply voice, banned words and hashtags for Orange Jelly and Plan and Organise.
- Later: record the demo video for Pinterest Standard access.
