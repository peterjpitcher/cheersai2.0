alter table public.link_in_bio_clicks add column if not exists link_label text;
create index if not exists link_in_bio_clicks_profile_created_idx
  on public.link_in_bio_clicks (profile_id, created_at desc);
create index if not exists link_in_bio_page_views_profile_created_idx
  on public.link_in_bio_page_views (profile_id, created_at desc);
