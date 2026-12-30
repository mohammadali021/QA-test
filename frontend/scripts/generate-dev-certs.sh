#!/usr/bin/env sh
set -eu

CERT_DIR="$(cd "$(dirname "$0")/.." && pwd)/certs"
mkdir -p "$CERT_DIR"

if [ -f "$CERT_DIR/dev.key" ] && [ -f "$CERT_DIR/dev.crt" ]; then
  exit 0
fi

echo "==> ساخت گواهی self-signed در $CERT_DIR"
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$CERT_DIR/dev.key" \
  -out "$CERT_DIR/dev.crt" \
  -days 3650 \
  -subj "/CN=localhost/O=Boloot Dev" \
  -addext "subjectAltName=DNS:localhost,DNS:127.0.0.1,IP:127.0.0.1"
