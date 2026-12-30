#!/bin/sh
set -eu

CERT_DIR=/etc/nginx/certs
CERT_FILE="$CERT_DIR/fullchain.pem"
KEY_FILE="$CERT_DIR/privkey.pem"
HOST_CERT=/etc/nginx/certs-host/fullchain.pem
HOST_KEY=/etc/nginx/certs-host/privkey.pem
CONF=/etc/nginx/conf.d/default.conf
TEMPLATE=/etc/nginx/maskiina.conf.template

if [ -s "$HOST_CERT" ] && [ -s "$HOST_KEY" ]; then
  echo "Using TLS certificate from docker/certs."
  cp "$HOST_CERT" "$CERT_FILE"
  cp "$HOST_KEY" "$KEY_FILE"
  chmod 644 "$CERT_FILE"
  chmod 600 "$KEY_FILE"
elif [ ! -s "$CERT_FILE" ] || [ ! -s "$KEY_FILE" ]; then
  echo "No TLS certificate mounted; generating a local self-signed certificate."
  mkdir -p "$CERT_DIR"
  openssl req -x509 -nodes -newkey rsa:2048 -days 30 \
    -subj "/CN=localhost" \
    -keyout "$KEY_FILE" \
    -out "$CERT_FILE" >/dev/null 2>&1
  chmod 644 "$CERT_FILE"
  chmod 600 "$KEY_FILE"
fi

ORIGIN="${APP_PUBLIC_URL:-https://localhost}"
ORIGIN="${ORIGIN%/}"
case "$ORIGIN" in
  https://*) ;;
  *)
    echo "APP_PUBLIC_URL must be an https:// URL." >&2
    exit 1
    ;;
esac

# If the public URL has no port and HTTPS is published on a non-default port, keep that port.
HOSTPORT="${ORIGIN#https://}"
HTTPS_PORT="${HTTPS_PORT:-443}"
case "$HOSTPORT" in
  *:*) ;;
  *)
    if [ "$HTTPS_PORT" != "443" ]; then
      ORIGIN="${ORIGIN}:${HTTPS_PORT}"
    fi
    ;;
esac

cp "$TEMPLATE" "$CONF"
sed -i "s|__APP_PUBLIC_URL__|${ORIGIN}|g" "$CONF"
