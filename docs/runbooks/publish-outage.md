# Runbook: Facebook and Instagram posts are not going out

**Last updated:** 24 December 2026
**Severity:** critical

Facebook and Instagram posts are sent by the Supabase edge function `publish-queue`. Vercel Cron calls `/api/cron/publish-scheduler` every minute and that route invokes the function. QStash, `/api/webhooks/qstash-publish` and `src/lib/publishing/handler.ts` play no part. LinkedIn and Pinterest (`platform-send` cron) and Google (`google-posts` cron) are separate senders with their own job tables.

A job in `publish_jobs` is `queued`, `in_progress`, `succeeded`, `failed` or `held`. There is no `platform` column: the platform is on `content_items`.

The queries below only read. Run them in the Supabase SQL editor for the project `cheers` (`nbkjciurhvkfpcpatbnt`).

## 1. Is the sender running?

```sql
select last_run_at, now() - last_run_at as age, last_run_source
from worker_heartbeats
where name = 'publish-queue';
```

- **Under two minutes old:** the sender is running. Go to step 2.
- **Older:** nothing is being sent. Go to "The sender is not running".

The heartbeat is written only after a clean run, and the operator is emailed after 10 minutes without one. A single post can still fail in a clean run.

## 2. What is waiting, stuck or failed?

```sql
select j.status, c.platform, c.placement, count(*), min(j.next_attempt_at) as earliest
from publish_jobs j
join content_items c on c.id = j.content_item_id
where j.status in ('queued', 'in_progress', 'held')
   or (j.status = 'failed' and j.resolved_at is null)
group by 1, 2, 3
order by 1, 2, 3;
```

```sql
select j.id, c.platform, c.placement, c.scheduled_for, j.status, j.attempt,
       coalesce(j.last_error, j.error_message) as reason, j.updated_at
from publish_jobs j
join content_items c on c.id = j.content_item_id
where (j.status = 'queued' and j.next_attempt_at < now() - interval '10 minutes')
   or (j.status = 'in_progress' and j.updated_at < now() - interval '15 minutes')
   or (j.status = 'failed' and j.updated_at > now() - interval '24 hours')
order by j.updated_at desc;
```

| What you see | What it means |
|---|---|
| `queued` and more than 10 minutes late | The function is not reaching the job. Read its logs (step 3) |
| `in_progress` for more than 15 minutes | The run stopped part way. The next run puts it back in the queue by itself. Check the page first: the post may already be live |
| `failed`, reason mentions a token, session or permission | The connection needs signing in again: `token-reconnection.md` |
| `failed`, reason mentions a limit | Meta is limiting the account. Wait an hour, then retry |
| `held` | The brand's plan does not allow sending. Look at `hold_reason` |

## 3. Read the logs

- **The function:** Supabase dashboard, Edge Functions, `publish-queue`, Logs. Its lines start `[publish-queue]`.
- **The scheduler:** Vercel, project `oj-cheersai2-0`, Logs, filtered to `/api/cron/publish-scheduler`. A 200 here does not prove that posts were sent: the function reports some failures inside a successful reply.
- **Meta itself:** https://metastatus.com

## Fixes

### The sender is not running

1. In Vercel, check that the latest production deployment succeeded and that the `publish-scheduler` cron is running.
2. If the route answers 401, `CRON_SECRET` is missing or wrong. If it answers 500, the reason is in its log line.
3. If the function was released recently, compare its version and time (Supabase dashboard, or `npx supabase functions list`) with the last merge that touched `supabase/functions/`. A merge does not release the function: it is deployed separately with the command below. To go back, check out the last good commit and deploy the function by name, never all of them:

```bash
npx supabase functions deploy publish-queue --project-ref nbkjciurhvkfpcpatbnt --use-api --yes
```

### A post failed

1. Fix the cause first, such as the connection.
2. **Look at the Facebook page or Instagram account.** If Meta took the post but its answer was lost, a retry posts it twice.
3. If it is not there, press Retry on the post in the planner. Do not edit `publish_jobs` by hand: Retry also checks the connection and clears the old error.

### Many posts are overdue after an outage

They are sent as soon as the sender recovers, however late they are, 20 a minute at most. A feed post has no late limit today; a story fails if it is more than ten minutes late. Before restarting the sender, use the planner to move or delete any post that should no longer go out, such as one for an event that has finished.

## Afterwards

1. Run the queries in steps 1 and 2 again: a fresh heartbeat, and nothing overdue.
2. See the next scheduled post arrive on the page itself.
3. Failure emails are sent hourly, at half past, by `notify-failures`. It only looks back two hours, so after a long outage check the planner for failures nobody was told about.
