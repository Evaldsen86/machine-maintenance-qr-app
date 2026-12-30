# Shared helpers for local PostgreSQL backup and restore.
# Never prints passwords or full connection URLs.

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing required command: $1" >&2
    exit 1
  }
}

parse_database_url() {
  local url="${1:-}"
  if [ -z "$url" ]; then
    echo "DATABASE_URL is required." >&2
    exit 1
  fi
  python3 - "$url" <<'PY'
import sys
from urllib.parse import urlparse, unquote
u = urlparse(sys.argv[1])
if u.scheme not in ("postgres", "postgresql"):
    raise SystemExit("DATABASE_URL must be a postgresql:// URL")
host = u.hostname or ""
print(host)
print(str(u.port or 5432))
print(unquote(u.username or ""))
print(unquote(u.password or ""))
print((u.path or "/").lstrip("/"))
PY
}

assert_local_host() {
  local host="$1"
  case "$host" in
    localhost|127.0.0.1|::1|postgres) ;;
    *)
      echo "Refusing to use a database host that is not local." >&2
      exit 1
      ;;
  esac
}

load_parsed_url() {
  local parsed
  parsed="$(parse_database_url "$1")"
  DB_HOST="$(printf '%s\n' "$parsed" | sed -n '1p')"
  DB_PORT="$(printf '%s\n' "$parsed" | sed -n '2p')"
  DB_USER="$(printf '%s\n' "$parsed" | sed -n '3p')"
  DB_PASSWORD="$(printf '%s\n' "$parsed" | sed -n '4p')"
  DB_NAME="$(printf '%s\n' "$parsed" | sed -n '5p')"
  assert_local_host "$DB_HOST"
}
