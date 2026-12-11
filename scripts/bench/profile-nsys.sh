#!/usr/bin/env bash
# Reproducible Nsight Systems (nsys) timeline & CUDA Graph launch-gap profiler
# for Psionic H100 CC (sm_90) and RTX PRO 6000 Blackwell (sm_120) nodes (IE-16).
#
# Usage:
#   scripts/bench/profile-nsys.sh [--host local|<gcloud-vm>] [--zone us-central1-a] \
#     [--out-dir /mnt/nvme/profiles] [--duration 15] [--dry-run]

set -euo pipefail

HOST="local"
ZONE="us-central1-a"
PROJECT="openagentsgemini"
OUT_DIR="/mnt/nvme/profiles"
DURATION_SEC="15"
BIN_PATH="/mnt/nvme/bin/psionic-qwen4-cli"
MODEL_PATH="/mnt/nvme/models/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    --zone) ZONE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --duration) DURATION_SEC="$2"; shift 2 ;;
    --bin) BIN_PATH="$2"; shift 2 ;;
    --model) MODEL_PATH="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REPORT_BASE="${OUT_DIR}/psionic-nsys-${STAMP}"

REMOTE_CMD=$(cat <<EOF
set -euo pipefail
mkdir -p "${OUT_DIR}"
timeout "$((DURATION_SEC + 120))" nsys profile \
  --trace=cuda,nvtx,osrt \
  --cuda-graph-trace=node \
  --sample=none \
  --force-overwrite=true \
  -o "${REPORT_BASE}" \
  "${BIN_PATH}" --model "${MODEL_PATH}" --prompt "Write an iterative binary search in C11." --n-predict 64 --draft-k 3
nsys stats --report cuda_gpu_kern_sum --format csv "${REPORT_BASE}.nsys-rep" | head -n 25 > "${REPORT_BASE}-top20-kernels.csv"
cat "${REPORT_BASE}-top20-kernels.csv"
EOF
)

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[dry-run] host=${HOST} zone=${ZONE} report=${REPORT_BASE}"
  echo "${REMOTE_CMD}"
  exit 0
fi

if [[ "${HOST}" == "local" ]]; then
  bash -c "${REMOTE_CMD}"
else
  timeout "$((DURATION_SEC + 180))" gcloud compute ssh "${HOST}" \
    --zone="${ZONE}" \
    --project="${PROJECT}" \
    --command="${REMOTE_CMD}"
fi
