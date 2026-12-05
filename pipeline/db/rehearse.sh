#!/usr/bin/env bash
# Apply every migration to a throwaway local PostgreSQL that mimics Supabase's
# API roles, then run the rehearsal checks. Never touches a remote database.
# Usage: pipeline/db/rehearse.sh   (needs initdb/pg_ctl/psql 17 on PATH)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
port=$(( 55000 + RANDOM % 5000 ))
cleanup() { pg_ctl -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
initdb -D "$tmp/data" -U postgres -A trust >/dev/null
pg_ctl -D "$tmp/data" -o "-p $port -k $tmp -c listen_addresses=''" -l "$tmp/log" -w start >/dev/null
run() { psql -X -q -v ON_ERROR_STOP=1 -h "$tmp" -p "$port" -U postgres -d postgres "$@"; }
run <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
grant usage on schema public, auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
SQL
# The reader integration uses the existing workspace, archive and daily claim schema.
for migration in "$here"/../../supabase/migrations/*.sql; do
  name="$(basename "$migration")"
  [[ "$name" > 20261031002813_daily_briefings.sql ]] && break
  run -f "$migration"
done
for migration in "$here"/migrations/*.sql; do node "$here/with-journal.mjs" "$migration" | run; done
run -c "do \$\$ begin assert (select count(*) from public.pipeline_schema_migrations) = (select count(*) from (values $(for m in "$here"/migrations/*.sql; do printf "('%s')," "$(basename "$m" .sql)"; done | sed 's/,$//')) v), 'every migration is journaled'; end \$\$;"
for check in "$here"/tests/*.sql; do run -f "$check"; done
