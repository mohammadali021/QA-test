#!/usr/bin/env bash
# Build :latest, then tag and push :$PIPELINE_ID as well.
#
# Usage:
#   ci/docker-build-push.sh <name> <Dockerfile> <context> <pipeline_id>

set -euo pipefail

NAME="${1:?image name required (e.g. frontend)}"
DOCKERFILE="${2:?Dockerfile path required}"
CONTEXT="${3:?build context required}"
PIPE_TAG="${4:?pipeline id required}"

REGISTRY="${REGISTRY:-jfrog.balout.co/all-docker/qa}"
IMAGE_LATEST="${REGISTRY}/${NAME}:latest"
IMAGE_PIPE="${REGISTRY}/${NAME}:${PIPE_TAG}"

export DOCKER_BUILDKIT=1
export BUILDX_NO_DEFAULT_ATTESTATIONS=1
export COMPOSE_BAKE=false

echo "==> Building ${IMAGE_LATEST}"
BUILD_ARGS=(
  -f "${DOCKERFILE}"
  -t "${IMAGE_LATEST}"
)
if docker build --help 2>&1 | grep -q -- '--provenance'; then
  BUILD_ARGS+=(--provenance=false --sbom=false)
fi

docker build "${BUILD_ARGS[@]}" "${CONTEXT}"

echo "==> Tag ${IMAGE_PIPE}"
docker tag "${IMAGE_LATEST}" "${IMAGE_PIPE}"

echo "==> Push ${IMAGE_LATEST}"
docker push "${IMAGE_LATEST}"

echo "==> Push ${IMAGE_PIPE}"
docker push "${IMAGE_PIPE}"

echo "==> Done: ${IMAGE_LATEST} and ${IMAGE_PIPE}"
