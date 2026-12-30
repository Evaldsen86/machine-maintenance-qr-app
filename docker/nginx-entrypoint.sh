#!/bin/sh
set -eu

CERT_DIR=/etc/nginx/certs
CERT_FILE="$CERT_DIR/fullchain.pem"
KEY_FILE="$CERT_DIR/privkey.pem"
HOST_CERT=/etc/nginx/certs-host/fullchain.pem
HOST_KEY=/etc/nginx/certs-host/privkey.pem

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
