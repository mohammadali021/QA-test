#!/usr/bin/env bash
# Production deploy on target server:
#   1) git clone / pull
#   2) docker pull images from jfrog.balout.co/docker/qa
#   3) docker compose -f docker-compose-prod.yml up -d
#
# Required CI variables (Protected):
#   DEPLOY_SERVER_HOST, DEPLOY_SERVER_USER, DEPLOY_SERVER_PASSWORD
# Optional:
#   DEPLOY_DIR, REGISTRY
# Note: no docker login to JFrog — pull directly from jfrog.balout.co/docker/qa

set -euo pipefail

: "${DEPLOY_SERVER_HOST:?DEPLOY_SERVER_HOST تنظیم نشده}"
: "${DEPLOY_SERVER_USER:?DEPLOY_SERVER_USER تنظیم نشده}"
: "${DEPLOY_SERVER_PASSWORD:?DEPLOY_SERVER_PASSWORD تنظیم نشده}"

REGISTRY="${REGISTRY:-jfrog.balout.co/docker/qa}"
DEPLOY_DIR="${DEPLOY_DIR:-/home/balout/balout-qa-service}"
GIT_REPO_URL="${GIT_REPO_URL:-https://gitlab.balout.co/qa/balout-qa-service.git}"
BRANCH="${CI_COMMIT_REF_NAME:-${CI_DEFAULT_BRANCH:-main}}"
PIPE_TAG="${CI_PIPELINE_ID:?CI_PIPELINE_ID تنظیم نشده}"

if ! command -v sshpass >/dev/null 2>&1; then
  echo "خطا: sshpass روی runner نصب نیست (apt/yum install sshpass)"
  exit 1
fi

SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR)
export SSHPASS="${DEPLOY_SERVER_PASSWORD}"

remote() {
  sshpass -e ssh "${SSH_OPTS[@]}" "${DEPLOY_SERVER_USER}@${DEPLOY_SERVER_HOST}" "$@"
}

# Private clone: use CI_JOB_TOKEN when available
CLONE_URL="${GIT_REPO_URL}"
if [[ -n "${CI_JOB_TOKEN:-}" ]]; then
  CLONE_URL="https://gitlab-ci-token:${CI_JOB_TOKEN}@gitlab.balout.co/qa/balout-qa-service.git"
fi

echo "==> Deploy to ${DEPLOY_SERVER_USER}@${DEPLOY_SERVER_HOST}:${DEPLOY_DIR}"
echo "    branch=${BRANCH} pipeline_id=${PIPE_TAG} registry=${REGISTRY}"

remote bash -s <<EOF
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR}"
CLONE_URL="${CLONE_URL}"
BRANCH="${BRANCH}"
REGISTRY="${REGISTRY}"
PIPE_TAG="${PIPE_TAG}"

mkdir -p "\$(dirname "\$DEPLOY_DIR")"

if [[ -d "\$DEPLOY_DIR/.git" ]]; then
  echo "==> Repo exists — fetch/reset to \$BRANCH"
  cd "\$DEPLOY_DIR"
  git remote set-url origin "\$CLONE_URL" || true
  git fetch --prune origin
  git checkout -B "\$BRANCH" "origin/\$BRANCH" 2>/dev/null \\
    || git checkout -B "\$BRANCH" "\$BRANCH" 2>/dev/null \\
    || git checkout "\$BRANCH"
  git reset --hard "origin/\$BRANCH" 2>/dev/null || git pull --ff-only origin "\$BRANCH" || true
else
  echo "==> git clone \$BRANCH"
  rm -rf "\$DEPLOY_DIR"
  git clone --branch "\$BRANCH" --single-branch "\$CLONE_URL" "\$DEPLOY_DIR"
  cd "\$DEPLOY_DIR"
fi

cd "\$DEPLOY_DIR"

# Persistent SQLite / user data — must exist before bind-mount
mkdir -p "\$DEPLOY_DIR/data"

if [[ ! -f .env ]]; then
  echo "==> Creating .env from .env.prod.example"
  cp .env.prod.example .env
  echo "توجه: .env با مقادیر نمونه ساخته شد — SECRET و پسورد را روی سرور عوض کنید."
fi

# Pin Playwright image to this pipeline tag in .env (not editable via UI)
PW_IMAGE="\$REGISTRY/playwright:\$PIPE_TAG"
grep -v '^PLAYWRIGHT_IMAGE=' .env > .env.tmp || true
printf 'PLAYWRIGHT_IMAGE=%s\n' "\$PW_IMAGE" >> .env.tmp
mv .env.tmp .env
echo "==> PLAYWRIGHT_IMAGE=\$PW_IMAGE"

echo "==> docker pull images from \$REGISTRY (pipeline id=\$PIPE_TAG) — بدون login"
docker pull "\$REGISTRY/backend:\$PIPE_TAG"
docker pull "\$REGISTRY/frontend:\$PIPE_TAG"
docker pull "\$REGISTRY/playwright:\$PIPE_TAG"

# Local latest tag for fallback — no push
docker tag "\$REGISTRY/playwright:\$PIPE_TAG" "\$REGISTRY/playwright:latest"

export HOST_PROJECT_ROOT="\$DEPLOY_DIR"
export BACKEND_IMAGE="\$REGISTRY/backend:\$PIPE_TAG"
export FRONTEND_IMAGE="\$REGISTRY/frontend:\$PIPE_TAG"
export PLAYWRIGHT_IMAGE="\$PW_IMAGE"

echo "==> Images:"
echo "    BACKEND_IMAGE=\$BACKEND_IMAGE"
echo "    FRONTEND_IMAGE=\$FRONTEND_IMAGE"
echo "    PLAYWRIGHT_IMAGE=\$PLAYWRIGHT_IMAGE"

echo "==> docker compose -f docker-compose-prod.yml up -d"
docker compose -f docker-compose-prod.yml --env-file .env up -d

echo "==> status"
docker compose -f docker-compose-prod.yml ps
EOF

echo "==> Deploy finished"
