#!/usr/bin/env bash
# Load saved images from docker-images/ (offline/airgap)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=images/common.sh
source "$SCRIPT_DIR/images/common.sh"

BACKEND_TAG="${BACKEND_TAG:-jfrog.balout.co/docker/qa/backend:latest}"
FRONTEND_TAG="${FRONTEND_TAG:-jfrog.balout.co/docker/qa/frontend:latest}"
PLAYWRIGHT_RUNTIME="${PLAYWRIGHT_RUNTIME:-jfrog.balout.co/docker/qa/playwright:latest}"
PLAYWRIGHT_LEGACY="${PLAYWRIGHT_LEGACY:-jfrog.balout.co/docker/qa/playwright:v1.53.2-jammy}"

DEPS_IMAGES=(
  "prom/prometheus:v2.47.0"
  "grafana/grafana:10.1.2"
  "grafana/k6:latest"
  "$PLAYWRIGHT_RUNTIME"
  "python:3.12-slim"
  "node:20-alpine"
  "docker:27-cli"
)

require_docker

load_dir() {
  local dir="$1"
  [[ -d "$dir" ]] || return 0
  shopt -s nullglob
  local tar
  for tar in "$dir"/*.tar; do
    log "بارگذاری: $tar"
    docker load -i "$tar"
  done
  shopt -u nullglob
}

load_dir "$DEPS_DIR"
load_dir "$APP_DIR"

# If only legacy v1.53.2-jammy was loaded, also tag as :latest
if ! image_exists "$PLAYWRIGHT_RUNTIME" && image_exists "$PLAYWRIGHT_LEGACY"; then
  log "تگ‌گذاری Playwright legacy → $PLAYWRIGHT_RUNTIME"
  docker tag "$PLAYWRIGHT_LEGACY" "$PLAYWRIGHT_RUNTIME"
fi

for image in "$BACKEND_TAG" "$FRONTEND_TAG" "${DEPS_IMAGES[@]}"; do
  if image_exists "$image"; then
    log "آماده: $image"
  else
    warn "هنوز موجود نیست: $image"
  fi
done

log "تمام"
