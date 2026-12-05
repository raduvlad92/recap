#!/usr/bin/env bash
# Apply pending pipeline migrations to the recap Supabase project, in order,
# through the Management API. Each file is applied once; its name and SHA-256
# are recorded in pipeline_schema_migrations in the same request.
# Needs SUPABASE_ACCESS_TOKEN (a Supabase personal access token). Rehearse first
# with pipeline/db/rehearse.sh.
# Usage: SUPABASE_ACCESS_TOKEN=... pipeline/db/apply.sh [--dry-run]
set -euo pipefail
ref="zlfdqzabsfndifxiqguo"
here="$(cd "$(dirname "$0")" && pwd)"
dry="${1:-}"
: "${SUPABASE_ACCESS_TOKEN:?Set SUPABASE_ACCESS_TOKEN}"
query() {
  local body
  body=$(SQL="$1" node -e 'process.stdout.write(JSON.stringify({query: process.env.SQL}))')
  curl -sS --fail-with-body -X POST "https://api.supabase.com/v1/projects/$ref/database/query" \
    -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H "Content-Type: application/json" --data-binary "$body"
}
exists=$(query "select to_regclass('public.pipeline_schema_migrations') is not null as present" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].present)))')
applied=""
if [ "$exists" = "true" ]; then
  applied=$(query "select coalesce(string_agg(name, ' '), '') as names from public.pipeline_schema_migrations" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s)[0].names))')
fi
for file in "$here"/migrations/*.sql; do
  name="$(basename "$file" .sql)"
  case " $applied " in *" $name "*) echo "applied  $name"; continue ;; esac
  sha="$(shasum -a 256 "$file" | cut -d' ' -f1)"
  if [ "$dry" = "--dry-run" ]; then echo "pending  $name $sha"; continue; fi
  # The journal row is written inside the migration's own transaction.
  query "$(node "$here/with-journal.mjs" "$file")" >/dev/null
  echo "applied  $name $sha"
done
