#!/usr/bin/env bash
# Cleanly delete a DeepSeek-V4.1-Flash Cloud TPU slice (including any QueuedResource)
# or Ironwood v7x-4 GCE VM, and verify zero orphaned slices remain.
#
# Usage:
#   scripts/gcp-tpu-deepseek/teardown.sh --name ds41f-verify-1 --zone us-east5-a
#   scripts/gcp-tpu-deepseek/teardown.sh --name ds41f-verify-1 --zone us-central1-c --profile v7x-4
set -euo pipefail

export SSH_CONNECTION=1

PROJECT="${GCP_PROJECT:-openagentsgemini}"
SLICE_NAME=""
ZONE=""
PROFILE="v5p-8"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-tpu-deepseek/teardown.sh --name NAME --zone ZONE [options]

Options:
  --name NAME          TPU slice or v7x-4 VM name (required)
  --zone ZONE          GCP zone (required)
  --project PROJECT    GCP project ID (default: openagentsgemini)
  --profile PROFILE    v5p-8 | v6e-16 | v5litepod-64 | v7x-4 (default: v5p-8)
  --dry-run            Print delete commands without executing
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)     SLICE_NAME="$2"; shift 2 ;;
    --zone)     ZONE="$2"; shift 2 ;;
    --project)  PROJECT="$2"; shift 2 ;;
    --profile)  PROFILE="$2"; shift 2 ;;
    --dry-run)  DRY_RUN="1"; shift ;;
    -h|--help)  usage; exit 0 ;;
    *)          echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$SLICE_NAME" || -z "$ZONE" ]]; then
  echo "ERROR: --name and --zone are required." >&2
  usage >&2
  exit 2
fi

echo "[teardown] Deleting ${SLICE_NAME} (profile=${PROFILE}, zone=${ZONE}, project=${PROJECT})..."

if [[ "$PROFILE" == "v7x-4" ]]; then
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  [DRY-RUN] gcloud compute instances delete ${SLICE_NAME} --project=${PROJECT} --zone=${ZONE} --quiet"
    exit 0
  fi
  timeout 180 gcloud compute instances delete "$SLICE_NAME" \
    --project="$PROJECT" --zone="$ZONE" --quiet || true
  REMAINING="$(timeout 30 gcloud compute instances list \
    --project="$PROJECT" --zones="$ZONE" --filter="name=${SLICE_NAME}" \
    --format='value(name)' 2>/dev/null || echo "")"
  if [[ -n "$REMAINING" ]]; then
    echo "ERROR: GCE VM ${SLICE_NAME} still present after teardown!" >&2
    exit 1
  fi
  echo "[teardown] Verified 0 matching GCE VMs remain."
  exit 0
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "  [DRY-RUN] gcloud alpha compute tpus queued-resources delete ${SLICE_NAME} --project=${PROJECT} --zone=${ZONE} --force --quiet"
  echo "  [DRY-RUN] gcloud compute tpus tpu-vm delete ${SLICE_NAME} --project=${PROJECT} --zone=${ZONE} --quiet"
  exit 0
fi

# Delete queued-resource (if created via FLEX_START) and tpu-vm (if created directly via SPOT/ON_DEMAND)
timeout 180 gcloud alpha compute tpus queued-resources delete "$SLICE_NAME" \
  --project="$PROJECT" --zone="$ZONE" --force --quiet >/dev/null 2>&1 || true

timeout 180 gcloud compute tpus tpu-vm delete "$SLICE_NAME" \
  --project="$PROJECT" --zone="$ZONE" --quiet >/dev/null 2>&1 || true

# Verify 0 matching slices or queued resources remain
REM_VM="$(timeout 30 gcloud compute tpus tpu-vm list \
  --project="$PROJECT" --zone="$ZONE" --filter="name~/${SLICE_NAME}$" \
  --format='value(name)' 2>/dev/null || echo "")"
REM_QR="$(timeout 30 gcloud alpha compute tpus queued-resources list \
  --project="$PROJECT" --zone="$ZONE" --filter="name~/${SLICE_NAME}$" \
  --format='value(name)' 2>/dev/null || echo "")"

if [[ -n "$REM_VM" || -n "$REM_QR" ]]; then
  echo "ERROR: Orphaned TPU resources remain! tpu-vm=[${REM_VM}] queued-resources=[${REM_QR}]" >&2
  exit 1
fi

echo "[teardown] Verified 0 matching TPU VMs and 0 matching QueuedResources remain in ${ZONE}."
