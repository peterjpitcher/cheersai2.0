#!/usr/bin/env bash
# A rebuild from scratch only: the media bucket policies of
# 20260714130000_multibrand_rls_membership.sql, applied as the owner of storage.objects.
# That migration skips them, with a warning, where its own role may not change the table,
# which would leave the older policies in place. Production has the newer ones.
# Usage: DATABASE_URL=postgresql://supabase_storage_admin:postgres@127.0.0.1:54322/postgres \
#          bash scripts/apply-storage-policies.sh
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the LOCAL database, as supabase_storage_admin}"
if ! [[ "$DATABASE_URL" =~ ^postgres(ql)?://([^@/?#]*@)?(127\.0\.0\.1|localhost)(:[0-9]+)?(/[^?#]*)?$ ]]; then
  echo "Refusing: DATABASE_URL is not a local database." >&2
  exit 1
fi

migration="$(dirname "${BASH_SOURCE[0]}")/../supabase/migrations/20260714130000_multibrand_rls_membership.sql"
# The one block of that file that touches storage.objects, from "do $$" to "end $$;",
# without its "skip when not allowed" ending: here a refusal must fail.
block="$(awk '
  /^-- storage\.objects media bucket/ { found = 1 }
  found && /^do \$\$/ { inside = 1 }
  inside && /^exception$/ { print "end $$;"; exit }
  inside { print }
' "$migration")"
[ "$(grep -c 'create policy media_' <<<"$block")" = 4 ] || { echo "Expected four media policies in $migration" >&2; exit 1; }
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 <<<"$block"
echo "Applied the media bucket policies."
