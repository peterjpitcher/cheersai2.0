-- The booking key is stored and compared as a SHA-256 hash.
-- The new column is not granted to anon or authenticated.
alter table public.accounts add column if not exists booking_ingest_secret_hash text;

update public.accounts
set booking_ingest_secret_hash = encode(sha256(convert_to(booking_ingest_secret, 'UTF8')), 'hex')
where booking_ingest_secret is not null
  and booking_ingest_secret_hash is null;

create unique index if not exists accounts_booking_ingest_secret_hash_key
  on public.accounts (booking_ingest_secret_hash)
  where booking_ingest_secret_hash is not null;

revoke all (booking_ingest_secret_hash) on table public.accounts from anon, authenticated;
