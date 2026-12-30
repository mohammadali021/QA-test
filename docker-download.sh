#!/usr/bin/env bash

set -euo pipefail

DOCKER_VER="27.5.1"
CONTAINERD_VER="1.7.24-1"

# Versions available in the Noble repo
BUILDX_VER="0.34.1"
COMPOSE_VER="2.36.2"

mkdir -p docker-offline
cd docker-offline

BASE_URL="https://download.docker.com/linux/ubuntu/dists/noble/pool/stable/amd64"

wget -c "${BASE_URL}/containerd.io_${CONTAINERD_VER}_amd64.deb"

wget -c "${BASE_URL}/docker-ce-cli_${DOCKER_VER}-1~ubuntu.24.04~noble_amd64.deb"

wget -c "${BASE_URL}/docker-ce_${DOCKER_VER}-1~ubuntu.24.04~noble_amd64.deb"

wget -c "${BASE_URL}/docker-buildx-plugin_${BUILDX_VER}-1~ubuntu.24.04~noble_amd64.deb"

wget -c "${BASE_URL}/docker-compose-plugin_${COMPOSE_VER}-1~ubuntu.24.04~noble_amd64.deb"

ls -lh *.deb