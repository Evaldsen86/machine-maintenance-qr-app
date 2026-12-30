#!/usr/bin/env bash
# Restore a custom-format PostgreSQL dump into a local database.
# The target database is created when missing. Non-local hosts are refused.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/local-db.sh
source "$ROOT/scripts/lib/local-db.sh"

require_cmd pg_restore
require_cmd psql
require_cmd createdb

DUMP=""
TARGET_URL="${TARGET_DATABASE_URL:-${DATABASE_URL:-}}"
CREATE_DB=1

usage() {
  cat <<'EOF'
Usage:
  TARGET_DATABASE_URL=postgresql://... scripts/postgres-restore.sh --dump FILE [--no-create]

Restores FILE into the target database. The database is created if it does not exist.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP="$2"; shift 2 ;;
    --no-create) CREATE_DB=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [ -z "$DUMP" ] || [ ! -f "$DUMP" ]; then
  echo "A readable --dump file is required." >&2
  exit 1
fi

load_parsed_url "$TARGET_URL"
export PGPASSWORD="$DB_PASSWORD"

if [ "$CREATE_DB" -eq 1 ]; then
  if ! psql --host="$DB_HOST" --port="$DB_PORT" --username="$DB_USER" --dbname=postgres -Atqc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -qx 1; then
    createdb --host="$DB_HOST" --port="$DB_PORT" --username="$DB_USER" "$DB_NAME"
  fi
fi

pg_restore \
  --host="$DB_HOST" \
  --port="$DB_PORT" \
  --username="$DB_USER" \
  --dbname="$DB_NAME" \
  --no-owner \
  --no-acl \
  --exit-on-error \
  "$DUMP"

unset PGPASSWORD
echo "Restore completed into local database ${DB_NAME}."
