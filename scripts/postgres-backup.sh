#!/usr/bin/env bash
# Local PostgreSQL backup. Writes a custom-format dump and verifies it with pg_restore --list.
# Does not print secrets. Refuses non-local database hosts.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/local-db.sh
source "$ROOT/scripts/lib/local-db.sh"

require_cmd pg_dump
require_cmd pg_restore

MODE="url"
OUT=""
COMPOSE_FILE="$ROOT/docker-compose.yml"

usage() {
  cat <<'EOF'
Usage:
  DATABASE_URL=postgresql://... scripts/postgres-backup.sh [--out FILE]
  scripts/postgres-backup.sh --compose [--out FILE]

Creates a custom-format dump under backups/ by default.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --compose) MODE="compose"; shift ;;
    --out) OUT="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

mkdir -p "$ROOT/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT:-$ROOT/backups/postgres_${STAMP}.dump}"

if [ "$MODE" = "compose" ]; then
  require_cmd docker
  if [ ! -f "$ROOT/.env" ]; then
    echo "Compose backup needs a local .env file." >&2
    exit 1
  fi
  # Read only the database name and user; never echo the password.
  POSTGRES_USER="$(awk -F= '/^POSTGRES_USER=/{print $2; exit}' "$ROOT/.env")"
  POSTGRES_DB="$(awk -F= '/^POSTGRES_DB=/{print $2; exit}' "$ROOT/.env")"
  if [ -z "$POSTGRES_USER" ] || [ -z "$POSTGRES_DB" ]; then
    echo "POSTGRES_USER and POSTGRES_DB must be set in .env." >&2
    exit 1
  fi
  docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl \
    > "$OUT"
else
  load_parsed_url "${DATABASE_URL:-}"
  export PGPASSWORD="$DB_PASSWORD"
  pg_dump \
    --host="$DB_HOST" \
    --port="$DB_PORT" \
    --username="$DB_USER" \
    --dbname="$DB_NAME" \
    --format=custom \
    --no-owner \
    --no-acl \
    --file="$OUT"
  unset PGPASSWORD
fi

if [ ! -s "$OUT" ]; then
  echo "Backup file was not created." >&2
  exit 1
fi

pg_restore --list "$OUT" >/dev/null
echo "Backup written and verified: $OUT"
