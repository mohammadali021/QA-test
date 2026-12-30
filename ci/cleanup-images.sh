#!/usr/bin/env bash
# After deploy: remove old pipeline image tags on the target server.
# Do not prune Playwright with prune -af (no permanent container; needed for login).
#
# CI variables: DEPLOY_SERVER_HOST, DEPLOY_SERVER_USER, DEPLOY_SERVER_PASSWORD
#               CI_PIPELINE_ID, REGISTRY, DEPLOY_DIR

set -euo pipefail

: "${DEPLOY_SERVER_HOST:?DEPLOY_SERVER_HOST تنظیم نشده}"
: "${DEPLOY_SERVER_USER:?DEPLOY_SERVER_USER تنظیم نشده}"
: "${DEPLOY_SERVER_PASSWORD:?DEPLOY_SERVER_PASSWORD تنظیم نشده}"

PIPE_TAG="${CI_PIPELINE_ID:?CI_PIPELINE_ID تنظیم نشده}"
REGISTRY="${REGISTRY:-jfrog.balout.co/docker/qa}"
DEPLOY_DIR="${DEPLOY_DIR:-/home/balout/balout-qa-service}"

if ! command -v sshpass >/dev/null 2>&1; then
  echo "خطا: sshpass روی runner نصب نیست"
  exit 1
fi

SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR)
export SSHPASS="${DEPLOY_SERVER_PASSWORD}"

echo "==> Cleanup old images on ${DEPLOY_SERVER_USER}@${DEPLOY_SERVER_HOST}"
echo "    keep tag=${PIPE_TAG} registry=${REGISTRY}"

sshpass -e ssh "${SSH_OPTS[@]}" "${DEPLOY_SERVER_USER}@${DEPLOY_SERVER_HOST}" bash -s <<EOF
set -euo pipefail

PIPE_TAG="${PIPE_TAG}"
REGISTRY="${REGISTRY}"
DEPLOY_DIR="${DEPLOY_DIR}"

echo "==> Disk before:"
df -h / | tail -1 || true
docker system df || true

echo "==> Remove dangling images only"
docker image prune -f

echo "==> Remove old pipeline tags (keep :\$PIPE_TAG and :latest)"
# Old numeric tags for backend/frontend/playwright in this registry
while read -r img; do
  [[ -z "\$img" ]] && continue
  tag="\${img##*:}"
  # Keep current pipeline tag and latest
  if [[ "\$tag" == "\$PIPE_TAG" || "\$tag" == "latest" ]]; then
    continue
  fi
  # Only pipeline-id-like tags (digits) or old playwright version
  if [[ "\$tag" =~ ^[0-9]+\$ ]] || [[ "\$tag" == v1.53.2-jammy ]]; then
    echo "  rmi \$img"
    docker rmi "\$img" 2>/dev/null || true
  fi
done < <(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E "^\${REGISTRY}/(backend|frontend|playwright):" || true)

# Ensure current deploy Playwright image exists (in case prior prune removed it)
PW_IMAGE="\${REGISTRY}/playwright:\${PIPE_TAG}"
if [[ -f "\$DEPLOY_DIR/.env" ]]; then
  # shellcheck disable=SC1091
  PW_FROM_ENV="\$(grep -E '^PLAYWRIGHT_IMAGE=' "\$DEPLOY_DIR/.env" | tail -1 | cut -d= -f2- || true)"
  if [[ -n "\$PW_FROM_ENV" ]]; then
    PW_IMAGE="\$PW_FROM_ENV"
  fi
fi
echo "==> Ensure Playwright image present: \$PW_IMAGE"
if ! docker image inspect "\$PW_IMAGE" >/dev/null 2>&1; then
  docker pull "\$PW_IMAGE"
fi
docker tag "\$PW_IMAGE" "\${REGISTRY}/playwright:latest" 2>/dev/null || true

echo "==> Disk after:"
df -h / | tail -1 || true
docker system df || true
docker images --format 'table {{.Repository}}\t{{.Tag}}\t{{.Size}}' | head -40 || true
EOF

echo "==> Cleanup finished"
