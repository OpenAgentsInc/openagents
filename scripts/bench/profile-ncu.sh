#!/usr/bin/env bash
# Reproducible Nsight Compute (ncu) kernel roofline, HBM BW %, occupancy, and
# local-memory spill profiler for Psionic H100 (sm_90) & RTX PRO 6000 (sm_120) (IE-16).
#
# Usage:
#   scripts/bench/profile-ncu.sh [--host local|<gcloud-vm>] [--zone us-central1-a] \
#     [--out-dir /mnt/nvme/profiles] [--kernel-regex "q4_moe|q4_dp4a|q4_qsa|q4_gdn|wgmma"] [--dry-run]

set -euo pipefail

HOST="local"
ZONE="us-central1-a"
PROJECT="openagentsgemini"
OUT_DIR="/mnt/nvme/profiles"
KERNEL_REGEX="q4_moe|q4_dp4a|q4_qsa|q4_gdn|q4_shexp|wgmma"
BIN_PATH="/mnt/nvme/bin/psionic-qwen4-cli"
MODEL_PATH="/mnt/nvme/models/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf"
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    --zone) ZONE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --kernel-regex) KERNEL_REGEX="$2"; shift 2 ;;
    --bin) BIN_PATH="$2"; shift 2 ;;
    --model) MODEL_PATH="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REPORT_BASE="${OUT_DIR}/psionic-ncu-${STAMP}"

REMOTE_CMD=$(cat <<EOF
set -euo pipefail
mkdir -p "${OUT_DIR}"
timeout 300 ncu \
  --set roofline \
  --kernel-name-base demangled \
  --kernel-name "regex:${KERNEL_REGEX}" \
  --launch-skip 4 \
  --launch-count 20 \
  --force-overwrite \
  -o "${REPORT_BASE}" \
  "${BIN_PATH}" --model "${MODEL_PATH}" --prompt "Explain FlashAttention-3 warp-group specialization." --n-predict 16
ncu --import "${REPORT_BASE}.ncu-rep" --csv --page raw | head -n 25 > "${REPORT_BASE}-roofline-top20.csv"
cat "${REPORT_BASE}-roofline-top20.csv"
EOF
)

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[dry-run] host=${HOST} zone=${ZONE} regex=${KERNEL_REGEX} report=${REPORT_BASE}"
  echo "${REMOTE_CMD}"
  exit 0
fi

if [[ "${HOST}" == "local" ]]; then
  bash -c "${REMOTE_CMD}"
else
  timeout 360 gcloud compute ssh "${HOST}" \
    --zone="${ZONE}" \
    --project="${PROJECT}" \
    --command="${REMOTE_CMD}"
fi
