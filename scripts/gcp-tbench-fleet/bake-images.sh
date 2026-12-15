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
ONLY_TASKS="${BAKE_ONLY_TASKS:-}"

if [ "${1:-}" = "--remote-gcp" ]; then
  BUILDER_NAME="oa-tb-bake-$(date -u +%m%d%H%M)"
  DOCKER_DISK="${BUILDER_NAME}-docker"
  echo "[bake-images] Launching ephemeral GCP c3d-highcpu-60 Spot builder ($BUILDER_NAME) in $ZONE..."
  gcloud compute disks create "$DOCKER_DISK" \
    --project="$PROJECT" --zone="$ZONE" --size=300GB --type=hyperdisk-balanced
  gcloud compute instances create "$BUILDER_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --machine-type=c3d-highcpu-60 --provisioning-model=SPOT \
    --max-run-duration=7200s --instance-termination-action=DELETE \
    --image-project=ubuntu-os-cloud --image-family=ubuntu-2404-lts-amd64 \
    --boot-disk-size=100GB --boot-disk-type=hyperdisk-balanced \
    --disk="name=${DOCKER_DISK},device-name=tbench-docker,mode=rw,auto-delete=no" \
    --scopes=cloud-platform
  trap 'gcloud compute instances delete "$BUILDER_NAME" --project="$PROJECT" --zone="$ZONE" --quiet || true' EXIT
  echo "[bake-images] Waiting for SSH on $BUILDER_NAME..."
  for _ in $(seq 1 40); do
    gcloud compute ssh "$BUILDER_NAME" --project="$PROJECT" --zone="$ZONE" --quiet --command="true" >/dev/null 2>&1 && break
    sleep 5
  done
  gcloud compute scp "$0" "${BUILDER_NAME}:/tmp/bake-images.sh" --project="$PROJECT" --zone="$ZONE" --quiet
  gcloud compute ssh "$BUILDER_NAME" --project="$PROJECT" --zone="$ZONE" --quiet --command="
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq &&
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io git ca-certificates &&
    sudo systemctl stop docker containerd &&
    sudo mkfs.ext4 -F /dev/disk/by-id/google-tbench-docker &&
    sudo mkdir -p /mnt/tbench-store /var/lib/docker /var/lib/containerd &&
    sudo mount -o noatime /dev/disk/by-id/google-tbench-docker /mnt/tbench-store &&
    sudo mkdir -p /mnt/tbench-store/docker /mnt/tbench-store/containerd &&
    sudo mount --bind /mnt/tbench-store/docker /var/lib/docker &&
    sudo mount --bind /mnt/tbench-store/containerd /var/lib/containerd &&
    sudo systemctl start containerd docker &&
    sudo MAX_DOCKER_BUILDS=8 PUSH_TO_AR=${PUSH_TO_AR} BAKE_ONLY_TASKS='${ONLY_TASKS}' GCP_PROJECT='${PROJECT}' GCP_ZONE='${ZONE}' OA_TBENCH_AR_PREFIX='${AR_PREFIX}' bash /tmp/bake-images.sh &&
    sudo systemctl stop docker containerd && sudo sync &&
    sudo umount /var/lib/docker /var/lib/containerd /mnt/tbench-store
  "
  gcloud compute instances delete "$BUILDER_NAME" --project="$PROJECT" --zone="$ZONE" --quiet
  trap - EXIT
  echo "[bake-images] Creating GCE snapshot $SNAPSHOT_NAME from $DOCKER_DISK..."
  gcloud compute snapshots delete "$SNAPSHOT_NAME" --project="$PROJECT" --quiet 2>/dev/null || true
  gcloud compute snapshots create "$SNAPSHOT_NAME" \
    --project="$PROJECT" --source-disk="$DOCKER_DISK" --source-disk-zone="$ZONE" --storage-location=us
  gcloud compute disks delete "$DOCKER_DISK" --project="$PROJECT" --zone="$ZONE" --quiet
  echo "[bake-images] Snapshot $SNAPSHOT_NAME ready!"
  exit 0
fi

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

if [ -n "$ONLY_TASKS" ]; then
  echo "[bake-images] Building selected tasks ($ONLY_TASKS) with concurrency=$MAX_BUILDS..."
  printf '%s\n' ${ONLY_TASKS//,/ } | awk -v d="$TB_DIR/tasks" '{print d "/" $1}' \
    | xargs -P "$MAX_BUILDS" -I{} bash -c 'build_one "$@"' _ {}
else
  echo "[bake-images] Building up to 102 images (51 env + 51 separate verifier) with concurrency=$MAX_BUILDS..."
  find "$TB_DIR/tasks" -mindepth 1 -maxdepth 1 -type d | sort \
    | xargs -P "$MAX_BUILDS" -I{} bash -c 'build_one "$@"' _ {}
fi

echo "[bake-images] All Terminal-Bench 4.1 (v4.1.0) images built!"
if [ -n "${BAKE_DOCKER_DISK_NAME:-}" ]; then
  echo "[bake-images] Creating GCE snapshot $SNAPSHOT_NAME from disk $BAKE_DOCKER_DISK_NAME ($ZONE)..."
  gcloud compute snapshots create "$SNAPSHOT_NAME" \
    --project="$PROJECT" \
    --source-disk="$BAKE_DOCKER_DISK_NAME" \
    --source-disk-zone="$ZONE" \
    --storage-location=us
fi
