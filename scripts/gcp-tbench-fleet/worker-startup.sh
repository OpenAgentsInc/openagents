#!/usr/bin/env bash
# Firm reason: 5 (GCE worker VM bootstrap mounting pre-baked Docker snapshot / NVMe Local SSD for <2s TB 4.1 container boot)
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
LOG="/var/log/oa-tbench-worker-startup.log"
exec > >(tee -a "$LOG") 2>&1

echo "[oa-tbench-worker] Bootstrapping Terminal-Bench 4.1 sandbox worker..."

META_HDR="Metadata-Flavor: Google"
AR_PREFIX="$(curl -sf -H "$META_HDR" http://metadata.google.internal/computeMetadata/v1/instance/attributes/OA_TBENCH_AR_PREFIX || true)"
ROLE="$(curl -sf -H "$META_HDR" http://metadata.google.internal/computeMetadata/v1/instance/attributes/OA_TBENCH_ROLE || echo cpu-sandbox)"
REPO_SHA="$(curl -sf -H "$META_HDR" http://metadata.google.internal/computeMetadata/v1/instance/attributes/OA_TBENCH_GIT_SHA || echo main)"

# 1. Mount pre-baked Docker disk if attached, else format NVMe Local SSD for /var/lib/docker
systemctl stop docker 2>/dev/null || true
mkdir -p /var/lib/docker /opt/openagents

if [ -b /dev/disk/by-id/google-tbench-docker ]; then
  echo "[oa-tbench-worker] Mounting pre-baked Hyperdisk /var/lib/docker..."
  mount -o noatime /dev/disk/by-id/google-tbench-docker /var/lib/docker
elif [ -b /dev/nvme0n1 ] && ! mountpoint -q /var/lib/docker; then
  echo "[oa-tbench-worker] Formatting NVMe Local SSD for /var/lib/docker..."
  mkfs.ext4 -F -m 0 -E lazy_itable_init=0,lazy_journal_init=0 /dev/nvme0n1
  mount -o discard,defaults,noatime /dev/nvme0n1 /var/lib/docker
fi

# 2. Install Docker + Node 22 + pnpm if missing
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl git jq docker.io
fi
if [ "$ROLE" = "gpu-sandbox" ] && ! dpkg -s nvidia-container-toolkit >/dev/null 2>&1; then
  curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg || true
  curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
    | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
    > /etc/apt/sources.list.d/nvidia-container-toolkit.list || true
  apt-get update -qq && apt-get install -y -qq nvidia-container-toolkit || true
  nvidia-ctk runtime configure --runtime=docker || true
fi

systemctl enable --now docker
if [ -n "$AR_PREFIX" ]; then
  gcloud auth configure-docker "$(echo "$AR_PREFIX" | cut -d/ -f1)" --quiet || true
fi

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
if ! command -v pnpm >/dev/null 2>&1; then
  npm install -g pnpm@10
fi

# 3. Sync OpenAgents repo + pinned Terminal-Bench v4.1.0 catalog
if [ ! -d /opt/openagents/.git ]; then
  git clone --depth 1 https://github.com/OpenAgentsInc/openagents.git /opt/openagents
fi
git -C /opt/openagents fetch --depth 1 origin "$REPO_SHA" || true
git -C /opt/openagents checkout -f FETCH_HEAD || true
(cd /opt/openagents && (pnpm install --prefer-offline --frozen-lockfile || pnpm install) && pnpm --dir packages/effect-acp build)

mkdir -p /root/.openagents/tbench
if [ ! -d /root/.openagents/tbench/terminal-bench/.git ]; then
  git clone https://github.com/harbor-framework/terminal-bench.git /root/.openagents/tbench/terminal-bench
fi
git -C /root/.openagents/tbench/terminal-bench fetch --depth 1 origin tag v4.1.0
git -C /root/.openagents/tbench/terminal-bench checkout -f 4070d6cef56a7d20cb5dc98d5e10ada88a6b9440

touch /var/run/oa-tbench-worker.ready
echo "[oa-tbench-worker] Ready!"
