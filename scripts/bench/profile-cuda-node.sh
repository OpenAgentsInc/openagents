#!/usr/bin/env bash
# Unified CUDA node profiling orchestrator (nsys timeline + ncu roofline + nvidia-smi dmon)
# for Confidential H100 (sm_90) and RTX PRO 6000 Blackwell (sm_120) nodes (IE-16).
#
# Usage:
#   scripts/bench/profile-cuda-node.sh [--mode both|nsys|ncu|dmon] [--host local|<gcloud-vm>] \
#     [--zone us-central1-a] [--out-dir /mnt/nvme/profiles] [--dry-run]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="both"
PASS_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    *) PASS_ARGS+=("$1"); shift ;;
  esac
done

case "${MODE}" in
  nsys)
    "${SCRIPT_DIR}/profile-nsys.sh" "${PASS_ARGS[@]+"${PASS_ARGS[@]}"}"
    ;;
  ncu)
    "${SCRIPT_DIR}/profile-ncu.sh" "${PASS_ARGS[@]+"${PASS_ARGS[@]}"}"
    ;;
  both)
    "${SCRIPT_DIR}/profile-nsys.sh" "${PASS_ARGS[@]+"${PASS_ARGS[@]}"}"
    "${SCRIPT_DIR}/profile-ncu.sh" "${PASS_ARGS[@]+"${PASS_ARGS[@]}"}"
    ;;
  dmon)
    echo "nvidia-smi dmon -s pucm -d 1 -c 30"
    ;;
  *)
    echo "Invalid --mode '${MODE}' (expected both, nsys, ncu, or dmon)" >&2
    exit 2
    ;;
esac
