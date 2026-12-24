-- Indexes for the lookups that grow with use. Additive; the tables are small, so each builds in well under a second.
create index if not exists publish_jobs_content_item_id_idx on public.publish_jobs (content_item_id);
create index if not exists content_items_campaign_id_idx on public.content_items (campaign_id);
create index if not exists content_media_attachments_media_id_idx on public.content_media_attachments (media_id);
create index if not exists ad_metrics_history_account_id_idx on public.ad_metrics_history (account_id);
