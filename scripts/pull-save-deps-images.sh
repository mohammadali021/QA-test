#!/usr/bin/env bash
# Pull (if missing) and save dependency images into docker-images/deps/

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=images/common.sh
source "$SCRIPT_DIR/images/common.sh"

# docker-compose runtime images + backend/frontend build bases
DEPS_IMAGES=(
  "prom/prometheus:v2.47.0"
  "grafana/grafana:10.1.2"
  "grafana/k6:latest"
  "python:3.12-slim"
  "node:20-alpine"
  "docker:27-cli"
)

# Build base only (not required on airgap destination)
PLAYWRIGHT_BASE="mcr.microsoft.com/playwright:v1.53.2-jammy"
# Runtime tag — must match PLAYWRIGHT_IMAGE default in compose/backend
PLAYWRIGHT_RUNTIME="${PLAYWRIGHT_RUNTIME:-jfrog.balout.co/docker/qa/playwright:latest}"
# Optional version tag for older scripts
PLAYWRIGHT_VERSION_TAG="${PLAYWRIGHT_VERSION_TAG:-jfrog.balout.co/docker/qa/playwright:v1.53.2-jammy}"

require_docker

for image in "${DEPS_IMAGES[@]}"; do
  ensure_image "$image"
  save_image "$image" "$DEPS_DIR"
done

# Offline Playwright image: @playwright/test preinstalled (no npm on airgap)
ensure_image "$PLAYWRIGHT_BASE"
log "بیلد ایمیج Playwright آفلاین: $PLAYWRIGHT_RUNTIME"
docker build -t "$PLAYWRIGHT_RUNTIME" -t "$PLAYWRIGHT_VERSION_TAG" "$ROOT_DIR/docker/playwright"
# Save :latest only — what backend/compose use at runtime
save_image "$PLAYWRIGHT_RUNTIME" "$DEPS_DIR"

log "تمام — فایل‌ها در $DEPS_DIR"
ls -lh "$DEPS_DIR"/*.tar 2>/dev/null || true
