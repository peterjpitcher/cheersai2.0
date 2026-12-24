-- One publish at a time per campaign, and a deleted campaign kept out of sight with its history.
alter table public.meta_campaigns
  add column if not exists publish_started_at timestamptz,
  add column if not exists archived_at timestamptz;
