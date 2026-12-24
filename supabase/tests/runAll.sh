#!/usr/bin/env bash
# Runs every verification script in this folder against a LOCAL database rebuilt
# from scratch (npm run db:rebuild), and stops at the first failure. A new
# script is picked up by being here, so none can be left out of CI.
# Usage: DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
#          bash supabase/tests/runAll.sh
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the LOCAL database}"
# The host itself must be this machine: a local name elsewhere in the address does not count.
if ! [[ "$DATABASE_URL" =~ ^postgres(ql)?://([^@/?#]*@)?(127\.0\.0\.1|localhost)(:[0-9]+)?(/[^?#]*)?$ ]]; then
  echo "Refusing: DATABASE_URL is not a local database." >&2
  exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")"
count=0
for script in *.sql *.sh; do
  [ "$script" = "runAll.sh" ] && continue
  echo "=== $script"
  case "$script" in
    *.sql) psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f "$script" ;;
    *.sh) bash "$script" ;;
  esac
  count=$((count + 1))
done
echo "=== all $count verification scripts passed"
