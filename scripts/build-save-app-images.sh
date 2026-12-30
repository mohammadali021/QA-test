#!/usr/bin/env bash
# Build and save backend/frontend images into docker-images/app/

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=images/common.sh
source "$SCRIPT_DIR/images/common.sh"

BACKEND_TAG="${BACKEND_TAG:-jfrog.balout.co/docker/qa/backend:latest}"
FRONTEND_TAG="${FRONTEND_TAG:-jfrog.balout.co/docker/qa/frontend:latest}"

require_docker
cd "$ROOT_DIR"

log "بیلد backend و frontend با docker compose"
docker compose build backend frontend

backend_id="$(docker image inspect shahab-load-test-backend --format '{{.Id}}')"
frontend_id="$(docker image inspect shahab-load-test-frontend --format '{{.Id}}')"

[[ -n "$backend_id" ]] || die "ایمیج backend بعد از بیلد پیدا نشد"
[[ -n "$frontend_id" ]] || die "ایمیج frontend بعد از بیلد پیدا نشد"

log "تگ‌گذاری ایمیج‌ها"
docker tag "$backend_id" "$BACKEND_TAG"
docker tag "$frontend_id" "$FRONTEND_TAG"

save_image "$BACKEND_TAG" "$APP_DIR"
save_image "$FRONTEND_TAG" "$APP_DIR"

log "تمام — فایل‌ها در $APP_DIR"
ls -lh "$APP_DIR"/*.tar 2>/dev/null || true
