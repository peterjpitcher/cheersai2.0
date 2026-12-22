-- LinkedIn and Pinterest, the send queue (tasks/SPEC-linkedin-pinterest-and-new-brands.md,
-- design point 4; approved by Peter on 22 December 2026).
--
-- What: public.platform_send_jobs, one row per LinkedIn or Pinterest content
-- item, recording where its send has got to.
--
-- Why: the live publish worker takes its due jobs from publish_jobs with no
-- platform filter and resets any job stuck for 15 minutes, so these platforms
-- must never write a publish_jobs row. The app sends them itself from this
-- table (src/lib/platform-send/, the platform-send cron).
--
-- Access: service role only. Every read and write goes through server code
-- with the service-role client, scoped by account_id, so RLS is on with no
-- policies and every privilege is revoked from public, anon and authenticated.
--
-- Written for production's shape. Purely additive: no existing row or
-- constraint changes. Apply BEFORE deploying the app: the cron reads the table.
--
-- Rollback (revert the app first, the cron reads the table):
--   drop table if exists public.platform_send_jobs;

create table if not exists public.platform_send_jobs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  content_item_id uuid not null references public.content_items(id) on delete cascade,
  platform text not null,
  state text not null default 'pending',
  -- Why a job is waiting (state 'held').
  hold_reason text,
  scheduled_for timestamptz not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  claimed_at timestamptz,
  sent_at timestamptz,
  platform_post_id text,
  platform_post_url text,
  last_error text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One send job per content item.
  constraint platform_send_jobs_content_item_key unique (content_item_id),
  constraint platform_send_jobs_platform_check check (platform in ('linkedin', 'pinterest')),
  constraint platform_send_jobs_state_check
    check (state in ('pending', 'sending', 'sent', 'failed', 'uncertain', 'held'))
);

comment on table public.platform_send_jobs is
  'One row per LinkedIn or Pinterest content item being sent (SPEC-linkedin-pinterest-and-new-brands). Service role only.';

create index if not exists platform_send_jobs_state_scheduled
  on public.platform_send_jobs (state, scheduled_for);

create index if not exists platform_send_jobs_account
  on public.platform_send_jobs (account_id);

alter table public.platform_send_jobs enable row level security;

revoke all on table public.platform_send_jobs from public, anon, authenticated;
grant all on table public.platform_send_jobs to service_role;
