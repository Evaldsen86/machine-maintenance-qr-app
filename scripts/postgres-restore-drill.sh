#!/usr/bin/env bash
# Restore drill against two fresh local databases. Never uses an existing app database.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/local-db.sh
source "$ROOT/scripts/lib/local-db.sh"

require_cmd psql
require_cmd createdb
require_cmd dropdb
require_cmd pg_dump
require_cmd pg_restore
require_cmd openssl
require_cmd python3

if ! sudo -n -u postgres true 2>/dev/null; then
  echo "The restore drill needs local PostgreSQL admin access via the postgres OS user." >&2
  exit 1
fi

STAMP="$(date -u +%Y%m%d%H%M%S)"
SRC_DB="maskiina_drill_src_${STAMP}"
DST_DB="maskiina_drill_dst_${STAMP}"
DUMP="$ROOT/backups/drill_${STAMP}.dump"
ROLE="maskiina_drill_${STAMP}"
ROLE_PASSWORD="$(openssl rand -hex 16)"
mkdir -p "$ROOT/backups"

cleanup() {
  sudo -u postgres dropdb --if-exists "$SRC_DB" >/dev/null 2>&1 || true
  sudo -u postgres dropdb --if-exists "$DST_DB" >/dev/null 2>&1 || true
  sudo -u postgres psql -v ON_ERROR_STOP=1 -qc "DROP ROLE IF EXISTS ${ROLE};" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Creating fresh drill databases."
sudo -u postgres psql -v ON_ERROR_STOP=1 -qc "CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}' CREATEDB;"
sudo -u postgres createdb --owner="$ROLE" "$SRC_DB"
sudo -u postgres createdb --owner="$ROLE" "$DST_DB"

SRC_URL="postgresql://${ROLE}:${ROLE_PASSWORD}@127.0.0.1:5432/${SRC_DB}"
DST_URL="postgresql://${ROLE}:${ROLE_PASSWORD}@127.0.0.1:5432/${DST_DB}"
JWT_SECRET="$(openssl rand -hex 32)"
SEED_PASSWORD="$(openssl rand -hex 12)Aa1"

echo "Applying migrations to the source database."
(
  cd "$ROOT/backend"
  DATABASE_URL="$SRC_URL" NODE_ENV=development JWT_SECRET="$JWT_SECRET" \
    npm run prisma:migrate:local
  DATABASE_URL="$SRC_URL" NODE_ENV=development JWT_SECRET="$JWT_SECRET" \
    SEED_PASSWORD="$SEED_PASSWORD" npm run seed:v1 >/dev/null
)

exact_counts() {
  local db="$1"
  sudo -u postgres psql -d "$db" -Atqc "
    SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename
  " | while read -r table; do
    [ -z "$table" ] && continue
    count="$(sudo -u postgres psql -d "$db" -Atqc "SELECT COUNT(*) FROM \"$table\"")"
    printf '%s=%s\n' "$table" "$count"
  done
}

echo "Backing up the source database."
DATABASE_URL="$SRC_URL" "$ROOT/scripts/postgres-backup.sh" --out "$DUMP"

echo "Restoring into the fresh destination database."
TARGET_DATABASE_URL="$DST_URL" "$ROOT/scripts/postgres-restore.sh" --dump "$DUMP" --no-create

echo "Comparing row counts."
SRC_COUNTS="$(exact_counts "$SRC_DB")"
DST_COUNTS="$(exact_counts "$DST_DB")"
if [ "$SRC_COUNTS" != "$DST_COUNTS" ]; then
  echo "Restore drill failed: row counts differ." >&2
  diff -u <(printf '%s\n' "$SRC_COUNTS") <(printf '%s\n' "$DST_COUNTS") >&2 || true
  exit 1
fi

TABLES="$(printf '%s\n' "$SRC_COUNTS" | wc -l | tr -d ' ')"
echo "Restore drill succeeded: ${TABLES} tables matched."
echo "Dump kept under backups/ for inspection and can be deleted afterwards."
