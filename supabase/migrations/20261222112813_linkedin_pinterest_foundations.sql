-- LinkedIn and Pinterest, piece 2: foundations
-- (tasks/SPEC-linkedin-pinterest-and-new-brands.md, approved by Peter on
-- 22 December 2026).
--
-- WHAT
-- 1. accounts.linkedin_enabled and accounts.pinterest_enabled: per-brand
--    switches, off by default and set only by a super-admin on /admin.
-- 2. A guard trigger on both, the same rule as accounts.google_posts_enabled
--    (20261114212215).
-- 3. content_items_platform_check, social_connections_provider_check and
--    oauth_states_provider_check also allow 'linkedin' and 'pinterest'.
--
-- WHY
-- Groundwork for the two new platforms. Nothing creates a row for either yet.
--
-- Purely additive: no row changes, and the only things dropped are the three
-- old CHECK definitions, each replaced by a wider one in the same statement.
-- The app selects the new columns on every sign-in, so this migration must be
-- applied BEFORE that code is deployed.
--
-- Access: the new columns take the table's existing grants and policies
-- (service_role writes, authenticated reads only since 20261115084453). The
-- new trigger function is revoked from public, anon and authenticated.
--
-- The public.platform enum is not widened. After
-- 20260926130000_local_rebuild_matches_production no column uses it, locally
-- or on production: the three columns below are text.
--
-- ROLLBACK (revert the app first; the narrower checks cannot be restored while
-- any linkedin or pinterest row exists):
--   drop trigger if exists accounts_guard_platform_switches on public.accounts;
--   drop function if exists public.guard_platform_switches();
--   alter table public.accounts
--     drop column if exists linkedin_enabled,
--     drop column if exists pinterest_enabled;
--   alter table public.content_items
--     drop constraint if exists content_items_platform_check,
--     add constraint content_items_platform_check
--       check (platform = any (array['facebook', 'instagram', 'gbp']));
--   alter table public.social_connections
--     drop constraint if exists social_connections_provider_check,
--     add constraint social_connections_provider_check
--       check (provider = any (array['facebook', 'instagram', 'gbp']));
--   alter table public.oauth_states
--     drop constraint if exists oauth_states_provider_check,
--     add constraint oauth_states_provider_check
--       check (provider = any (array['facebook', 'instagram', 'gbp']));

alter table public.accounts
  add column if not exists linkedin_enabled boolean not null default false,
  add column if not exists pinterest_enabled boolean not null default false;

comment on column public.accounts.linkedin_enabled is
  'LinkedIn posting for this brand. Off by default; set only by a super-admin (SPEC-linkedin-pinterest-and-new-brands).';
comment on column public.accounts.pinterest_enabled is
  'Pinterest posting for this brand. Off by default; set only by a super-admin (SPEC-linkedin-pinterest-and-new-brands).';

-- SECURITY INVOKER on purpose: current_user must be the caller's role.
create or replace function public.guard_platform_switches()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (new.linkedin_enabled is distinct from old.linkedin_enabled
      or new.pinterest_enabled is distinct from old.pinterest_enabled)
     and current_user in ('authenticated', 'anon')
     and not public.is_super_admin() then
    raise exception 'Only a super-admin can change LinkedIn or Pinterest posting for a brand.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function public.guard_platform_switches() is
  'Refuses a change to accounts.linkedin_enabled or accounts.pinterest_enabled from a user session unless the user is a super-admin.';

revoke all on function public.guard_platform_switches() from public, anon, authenticated;

create or replace trigger accounts_guard_platform_switches
  before update of linkedin_enabled, pinterest_enabled on public.accounts
  for each row
  execute function public.guard_platform_switches();

alter table public.content_items
  drop constraint if exists content_items_platform_check,
  add constraint content_items_platform_check
    check (platform = any (array['facebook', 'instagram', 'gbp', 'linkedin', 'pinterest']));

alter table public.social_connections
  drop constraint if exists social_connections_provider_check,
  add constraint social_connections_provider_check
    check (provider = any (array['facebook', 'instagram', 'gbp', 'linkedin', 'pinterest']));

alter table public.oauth_states
  drop constraint if exists oauth_states_provider_check,
  add constraint oauth_states_provider_check
    check (provider = any (array['facebook', 'instagram', 'gbp', 'linkedin', 'pinterest']));
