#!/usr/bin/env bash
# Shared helpers for pull/save/load of Docker images

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGES_DIR="${IMAGES_DIR:-$ROOT_DIR/docker-images}"
APP_DIR="$IMAGES_DIR/app"
DEPS_DIR="$IMAGES_DIR/deps"

mkdir -p "$APP_DIR" "$DEPS_DIR"

log() {
  printf '==> %s\n' "$*"
}

warn() {
  printf '!! %s\n' "$*" >&2
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_docker() {
  command -v docker >/dev/null 2>&1 || die "docker نصب نیست یا در PATH نیست"
}

image_exists() {
  docker image inspect "$1" >/dev/null 2>&1
}

tar_name_for_image() {
  echo "$1" | tr '/:' '--'
}

tar_path_for_image() {
  local image="$1"
  local dir="$2"
  printf '%s/%s.tar' "$dir" "$(tar_name_for_image "$image")"
}

ensure_image() {
  local image="$1"
  if image_exists "$image"; then
    log "موجود: $image"
    return 0
  fi
  log "دانلود: $image"
  docker pull "$image"
}

save_image() {
  local image="$1"
  local dir="$2"
  local tar_path
  tar_path="$(tar_path_for_image "$image" "$dir")"

  if ! image_exists "$image"; then
    die "ایمیج محلی پیدا نشد: $image"
  fi

  log "ذخیره: $image -> $tar_path"
  docker save -o "$tar_path" "$image"
}

load_image_if_missing() {
  local image="$1"
  local dir="$2"
  local tar_path
  tar_path="$(tar_path_for_image "$image" "$dir")"

  if image_exists "$image"; then
    log "ایمیج از قبل موجود است: $image"
    return 0
  fi

  if [[ ! -f "$tar_path" ]]; then
    warn "فایل tar پیدا نشد: $tar_path"
    return 1
  fi

  log "بارگذاری: $tar_path -> $image"
  docker load -i "$tar_path"
}
