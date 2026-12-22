#!/usr/bin/env bash
# Applies the migration to a throwaway Postgres database and runs the SQL tests.
# Requires a local PostgreSQL server (service postgresql start) and the `postgres` OS user.
set -euo pipefail
DB=notepad_test
cd "$(dirname "$0")/../.."
psql_pg() { su postgres -c "psql -v ON_ERROR_STOP=1 -q -X $*"; }
service postgresql start >/dev/null 2>&1 || true
for i in $(seq 1 20); do su postgres -c "pg_isready -q" && break || sleep 1; done
su postgres -c "dropdb --if-exists $DB" && su postgres -c "createdb $DB"
cp -r supabase /tmp/notepad_sql && chmod -R a+rX /tmp/notepad_sql
for f in /tmp/notepad_sql/tests/00_stubs.sql /tmp/notepad_sql/migrations/*.sql /tmp/notepad_sql/tests/*.test.sql; do
  echo "== $(basename "$f")"
  psql_pg "-d $DB -f $f"
done
rm -rf /tmp/notepad_sql
echo "DB tests OK"
