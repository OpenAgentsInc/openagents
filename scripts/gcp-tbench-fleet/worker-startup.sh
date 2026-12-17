#!/usr/bin/env bash
# Firm reason: 5 (GCE worker VM bootstrap mounting pre-baked Docker snapshot / NVMe Local SSD for <2s TB 4.1 container boot)
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
LOG="/var/log/oa-tbench-worker-startup.log"
exec > >(tee -a "$LOG") 2>&1
trap 'echo "[oa-tbench-worker] FAILED at line $LINENO" >&2; touch /var/run/oa-tbench-worker.failed' ERR

echo "[oa-tbench-worker] Bootstrapping Terminal-Bench 4.1 sandbox worker..."

META_HDR="Metadata-Flavor: Google"
AR_PREFIX="$(curl -sf -H "$META_HDR" http://metadata.google.internal/computeMetadata/v1/instance/attributes/OA_TBENCH_AR_PREFIX || true)"
ROLE="$(curl -sf -H "$META_HDR" http://metadata.google.internal/computeMetadata/v1/instance/attributes/OA_TBENCH_ROLE || echo cpu-sandbox)"
REPO_SHA="$(curl -sf -H "$META_HDR" http://metadata.google.internal/computeMetadata/v1/instance/attributes/OA_TBENCH_GIT_SHA || echo main)"

# 1. Mount pre-baked Docker+containerd disk if attached (Docker 29+ stores image blobs in /var/lib/containerd)
systemctl stop docker containerd 2>/dev/null || true
mkdir -p /mnt/tbench-store /var/lib/docker /var/lib/containerd /opt/openagents /opt/openagents-tbench

if [ -b /dev/disk/by-id/google-tbench-docker ]; then
  echo "[oa-tbench-worker] Mounting pre-baked Hyperdisk for Docker + containerd..."
  mount -o noatime /dev/disk/by-id/google-tbench-docker /mnt/tbench-store
  mkdir -p /mnt/tbench-store/docker /mnt/tbench-store/containerd
  mount --bind /mnt/tbench-store/docker /var/lib/docker
  mount --bind /mnt/tbench-store/containerd /var/lib/containerd
elif [ -b /dev/disk/by-id/google-local-nvme-ssd-0 ] && ! mountpoint -q /mnt/tbench-store; then
  echo "[oa-tbench-worker] Formatting GCP NVMe Local SSD for Docker + containerd..."
  mkfs.ext4 -F -m 0 -E lazy_itable_init=0,lazy_journal_init=0 /dev/disk/by-id/google-local-nvme-ssd-0
  mount -o discard,defaults,noatime /dev/disk/by-id/google-local-nvme-ssd-0 /mnt/tbench-store
  mkdir -p /mnt/tbench-store/docker /mnt/tbench-store/containerd
  mount --bind /mnt/tbench-store/docker /var/lib/docker
  mount --bind /mnt/tbench-store/containerd /var/lib/containerd
fi

# 2. Install Docker + Node 24 + pnpm 12 if missing (matches package.json engines/packageManager)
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

systemctl enable --now containerd docker
# Allow non-root gcloud-ssh runner users to talk to the local Docker daemon on ephemeral worker VMs
chmod 666 /var/run/docker.sock || true
if [ -n "$AR_PREFIX" ]; then
  gcloud auth configure-docker "$(echo "$AR_PREFIX" | cut -d/ -f1)" --quiet || true
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 24 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y -qq nodejs
fi
if ! command -v pnpm >/dev/null 2>&1 || [ "$(pnpm --version | cut -d. -f1)" -lt 12 ]; then
  npm install -g pnpm@12.14.0
fi

# 3. Sync OpenAgents repo + pinned Terminal-Bench v4.1.0 catalog into world-readable /opt paths
if [ ! -d /opt/openagents/.git ]; then
  git clone --depth 1 https://github.com/OpenAgentsInc/openagents.git /opt/openagents
fi
git -C /opt/openagents fetch --depth 1 origin "$REPO_SHA" || true
git -C /opt/openagents checkout -f FETCH_HEAD || true
(cd /opt/openagents && (pnpm install --prefer-offline --frozen-lockfile || pnpm install) && pnpm --dir packages/effect-acp build)

if [ ! -d /opt/openagents-tbench/terminal-bench/.git ]; then
  git clone https://github.com/harbor-framework/terminal-bench.git /opt/openagents-tbench/terminal-bench
fi
git -C /opt/openagents-tbench/terminal-bench fetch --depth 1 origin tag v4.1.0
git -C /opt/openagents-tbench/terminal-bench checkout -f 4070d6cef56a7d20cb5dc98d5e10ada88a6b9440
git config --system --add safe.directory '*'
chmod -R a+rX /opt/openagents /opt/openagents-tbench

# 4. Self-test runner import & TypeScript stripping before signaling readiness
(cd /opt/openagents && TBENCH_DIR=/opt/openagents-tbench/terminal-bench node --conditions=psionic-dev-tbench --experimental-strip-types evals/terminal-bench/run-psionic-code-tb41.mjs --tasks payments-pipeline-fix --mode plan --json >/dev/null)

touch /var/run/oa-tbench-worker.ready
echo "[oa-tbench-worker] Ready!"
