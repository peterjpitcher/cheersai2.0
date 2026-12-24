alter table public.publish_jobs drop constraint publish_jobs_status_check;
alter table public.publish_jobs add constraint publish_jobs_status_check
  check (status in ('queued', 'in_progress', 'succeeded', 'failed', 'held', 'uncertain'));
create unique index publish_jobs_one_live_per_post
  on public.publish_jobs (content_item_id, placement)
  where status in ('queued', 'in_progress', 'held', 'uncertain');
