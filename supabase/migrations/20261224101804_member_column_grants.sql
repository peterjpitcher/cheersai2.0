-- Signed-in and anonymous roles read only the columns the app shows.
-- The app reads these tables through the service role, which is unchanged.
-- A column added later is not readable by these roles until it is granted here.
revoke all on table public.accounts from anon, authenticated;
grant select (
  id, email, display_name, timezone, created_at, updated_at, auth_user_id,
  business_name, created_by_user_id, archived_at, paid_ads_enabled,
  tournaments_enabled, management_import_enabled, billing_override,
  offboarded_at, purge_after, google_posts_enabled, linkedin_enabled,
  pinterest_enabled
) on table public.accounts to anon, authenticated;

revoke all on table public.tournaments from anon, authenticated;
grant select (
  id, account_id, name, slug, status, base_image_square_id,
  base_image_story_id, house_rules_text, post_template, platforms,
  post_lead_hours, created_at, updated_at, sport
) on table public.tournaments to anon, authenticated;

revoke all on table public.social_connections from anon, authenticated;
grant select (
  id, account_id, provider, status, expires_at, display_name, last_synced_at,
  created_at, updated_at, metadata, platform_account_id,
  platform_account_name, scopes, token_expires_at, meta_user_id
) on table public.social_connections to anon, authenticated;

revoke all on table public.token_vault from anon, authenticated;
revoke all on table public.management_app_connections from anon, authenticated;
