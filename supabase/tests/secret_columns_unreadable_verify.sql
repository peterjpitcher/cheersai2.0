-- Check that keys and tokens are readable by the server only
-- (the member_column_grants and booking_ingest_secret_hash migrations).
--
--   1. Catalogue: neither anon nor authenticated can SELECT any hidden column, and
--      service_role can. token_vault and management_app_connections are hidden whole.
--   2. Ask the roles: reading each hidden column is refused with "permission denied".
--
-- Read-only: no rows are read or written, so it is safe to run on a local rebuild AND
-- against production. Run it as postgres, which can switch role. CI runs it on every fresh
-- rebuild (migration-check), so a later migration that grants a hidden column fails there.
-- Usage: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/secret_columns_unreadable_verify.sql

do $$
declare
  v_hidden record;
  v_role text;
  v_refused boolean;
begin
  for v_hidden in
    select h.relation, h.column_name
      from (values
        ('public.accounts', 'booking_ingest_secret'),
        ('public.accounts', 'booking_ingest_secret_hash'),
        ('public.tournaments', 'feed_api_key'),
        ('public.social_connections', 'access_token'),
        ('public.social_connections', 'refresh_token')
      ) as h(relation, column_name)
    union all
    select a.attrelid::regclass::text, a.attname::text
      from pg_attribute a
     where a.attrelid in ('public.token_vault'::regclass, 'public.management_app_connections'::regclass)
       and a.attnum > 0 and not a.attisdropped
  loop
    if not has_column_privilege('service_role', v_hidden.relation, v_hidden.column_name, 'SELECT') then
      raise exception 'service_role cannot SELECT %.% (server code would break)', v_hidden.relation, v_hidden.column_name;
    end if;
    foreach v_role in array array['anon', 'authenticated'] loop
      if has_column_privilege(v_role, v_hidden.relation, v_hidden.column_name, 'SELECT') then
        raise exception '% can SELECT %.%', v_role, v_hidden.relation, v_hidden.column_name;
      end if;
      v_refused := false;
      begin
        execute format('set local role %I', v_role);
        execute format('select %I from %s where false', v_hidden.column_name, v_hidden.relation);
        reset role;
      exception when insufficient_privilege then
        v_refused := true;
      end;
      reset role;
      if not v_refused then
        raise exception '% was allowed to read %.%', v_role, v_hidden.relation, v_hidden.column_name;
      end if;
    end loop;
  end loop;

  raise notice 'secret_columns_unreadable_verify: pass';
end $$;
