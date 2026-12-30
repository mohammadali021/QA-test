#!/usr/bin/env sh
set -eu

/app/scripts/generate-dev-certs.sh
exec "$@"
