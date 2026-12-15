#!/usr/bin/env bash
# Firm reason: 5 (Pre-bake all 51 TB 4.1 v4.1.0 environment & separate verifier Docker images into GCP Artifact Registry + Hyperdisk snapshot for <2s worker T_setup)
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
ZONE="${GCP_ZONE:-us-central1-a}"
AR_PREFIX="${OA_TBENCH_AR_PREFIX:-us-central1-docker.pkg.dev/${PROJECT}/openagents/tbench}"
SNAPSHOT_NAME="${OA_TBENCH_DOCKER_SNAPSHOT:-oa-tbench-v410-docker-snap}"
TB_COMMIT="4070d6cef56a7d20cb5dc98d5e10ada88a6b9440"
MAX_BUILDS="${MAX_DOCKER_BUILDS:-6}"
TB_DIR="${TBENCH_DIR:-$HOME/.openagents/tbench/terminal-bench}"
PUSH_TO_AR="${PUSH_TO_AR:-1}"

echo "[bake-images] Pinning Terminal-Bench v4.1.0 ($TB_COMMIT) in $TB_DIR..."
mkdir -p "$(dirname "$TB_DIR")"
if [ ! -d "$TB_DIR/.git" ]; then
  git clone https://github.com/harbor-framework/terminal-bench.git "$TB_DIR"
fi
git -C "$TB_DIR" fetch --depth 1 origin tag v4.1.0
git -C "$TB_DIR" checkout -f "$TB_COMMIT"

if [ "$PUSH_TO_AR" = "1" ]; then
  gcloud auth configure-docker "$(echo "$AR_PREFIX" | cut -d/ -f1)" --quiet
fi

build_one() {
  local task_dir="$1"
  local slug
  slug="$(basename "$task_dir")"
  if [ -f "$task_dir/environment/Dockerfile" ]; then
    local env_tag="${AR_PREFIX}/env-${slug}:v4.1.0"
    echo "[bake] env: $slug -> $env_tag"
    docker build -q -t "$env_tag" "$task_dir/environment"
    if [ "$PUSH_TO_AR" = "1" ]; then
      docker push -q "$env_tag"
    fi
  fi
  if [ -f "$task_dir/tests/Dockerfile" ]; then
    local ver_tag="${AR_PREFIX}/verifier-${slug}:v4.1.0"
    echo "[bake] verifier: $slug -> $ver_tag"
    docker build -q -t "$ver_tag" "$task_dir/tests"
    if [ "$PUSH_TO_AR" = "1" ]; then
      docker push -q "$ver_tag"
    fi
  fi
}
export -f build_one
export AR_PREFIX PUSH_TO_AR

echo "[bake-images] Building up to 102 images (51 env + 51 separate verifier) with concurrency=$MAX_BUILDS..."
find "$TB_DIR/tasks" -mindepth 1 -maxdepth 1 -type d | sort \
  | xargs -P "$MAX_BUILDS" -I{} bash -c 'build_one "$@"' _ {}

echo "[bake-images] All Terminal-Bench 4.1 (v4.1.0) images built!"
if [ -n "${BAKE_DOCKER_DISK_NAME:-}" ]; then
  echo "[bake-images] Creating GCE snapshot $SNAPSHOT_NAME from disk $BAKE_DOCKER_DISK_NAME ($ZONE)..."
  gcloud compute snapshots create "$SNAPSHOT_NAME" \
    --project="$PROJECT" \
    --source-disk="$BAKE_DOCKER_DISK_NAME" \
    --source-disk-zone="$ZONE" \
    --storage-location=us
fi
