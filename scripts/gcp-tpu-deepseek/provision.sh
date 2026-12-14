#!/usr/bin/env bash
# Provision a Google Cloud TPU slice (or Ironwood v7x-4 GCE VM) for zero-Python
# Psionic DeepSeek-V4.1-Flash-1214 inference (`psionic-deepseek-tpu-serve`, Plane 2).
#
# Supports strict sequential multi-zone fallback (zero duplicate slices) across:
#   - v5p-8        : 1 host, 4 chips (8 cores), 380 GiB HBM2e, 448 GiB DDR5 (TP=4, EP=4)
#   - v6e-16       : 4 hosts, 16 Trillium chips, 512 GiB HBM (TP=8, EP=16)
#   - v5litepod-64 : 16 hosts, 64 v5e chips, 1024 GiB HBM (TP=4, EP=64)
#   - v7x-4        : 1 host, 4 Ironwood chips (8 cores), 768 GiB HBM3E (TP=8, EP=8)
#   - auto         : sequential fallback v5p-8 -> v6e-16 -> v5litepod-64
#
# Usage:
#   scripts/gcp-tpu-deepseek/provision.sh --name ds41f-verify-1 --profile v5p-8
#   scripts/gcp-tpu-deepseek/provision.sh --name oa-serve-deepseek-1 --profile auto --provisioning-model SPOT --bootstrap
#   scripts/gcp-tpu-deepseek/provision.sh --dry-run --profile v6e-16 --name test-ds41f
set -euo pipefail

export SSH_CONNECTION=1

PROJECT="${GCP_PROJECT:-openagentsgemini}"
PROFILE="v5p-8"
SLICE_NAME=""
ZONES_OVERRIDE=""
PROVISIONING_MODEL="SPOT" # SPOT | FLEX_START | ON_DEMAND
MAX_RUN_DURATION="604800s"
VALID_UNTIL_DURATION="120s"
NETWORK_TAGS="oa-tpu-deepseek-https"
BOOT_DISK_SIZE="250GB"
DRY_RUN="0"
RUN_BOOTSTRAP="0"
BOOTSTRAP_EXTRA_ARGS=()

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-tpu-deepseek/provision.sh [options] [-- <bootstrap.sh args>]

Options:
  --name NAME                  TPU slice / VM name (default: oa-serve-deepseek-<profile>-<HHMM>)
  --project PROJECT            GCP project ID (default: openagentsgemini)
  --profile PROFILE            v5p-8 | v6e-16 | v5litepod-64 | v7x-4 | auto (default: v5p-8)
  --zones "z1 z2 ..."          Space-separated zone list override
  --provisioning-model MODEL   SPOT | FLEX_START | ON_DEMAND (default: SPOT)
  --max-run-duration DUR       FLEX_START lifetime cap (default: 604800s = 7 days)
  --valid-until-duration DUR   FLEX_START queue wait per zone (default: 120s)
  --tags TAGS                  Comma-separated network tags (default: oa-tpu-deepseek-https; "none" to omit)
  --boot-disk-size SIZE        Boot disk size for v7x-4 GCE VM (default: 250GB)
  --bootstrap                  Immediately run bootstrap.sh after provisioning
  --dry-run                    Print gcloud commands without provisioning
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)                 SLICE_NAME="$2"; shift 2 ;;
    --project)              PROJECT="$2"; shift 2 ;;
    --profile)              PROFILE="$2"; shift 2 ;;
    --zones)                ZONES_OVERRIDE="$2"; shift 2 ;;
    --provisioning-model)   PROVISIONING_MODEL="$2"; shift 2 ;;
    --max-run-duration)     MAX_RUN_DURATION="$2"; shift 2 ;;
    --valid-until-duration) VALID_UNTIL_DURATION="$2"; shift 2 ;;
    --tags)                 NETWORK_TAGS="$2"; shift 2 ;;
    --boot-disk-size)       BOOT_DISK_SIZE="$2"; shift 2 ;;
    --bootstrap)            RUN_BOOTSTRAP="1"; shift ;;
    --dry-run)              DRY_RUN="1"; shift ;;
    -h|--help)              usage; exit 0 ;;
    --)                     shift; BOOTSTRAP_EXTRA_ARGS=("$@"); break ;;
    *)                      echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$PROFILE" in
  v5p-8|v6e-16|v5litepod-64|v7x-4|auto) ;;
  *) echo "ERROR: --profile must be v5p-8, v6e-16, v5litepod-64, v7x-4, or auto (got: $PROFILE)" >&2; exit 2 ;;
esac

case "$PROVISIONING_MODEL" in
  SPOT|FLEX_START|ON_DEMAND) ;;
  *) echo "ERROR: --provisioning-model must be SPOT, FLEX_START, or ON_DEMAND (got: $PROVISIONING_MODEL)" >&2; exit 2 ;;
esac

if [[ -z "$SLICE_NAME" ]]; then
  CLEAN_PROF="${PROFILE//[^a-z0-9]/-}"
  SLICE_NAME="oa-ds41f-${CLEAN_PROF}-$(date -u +%m%d-%H%M)"
fi

profile_runtime() {
  case "$1" in
    v5p-8)        echo "v2-alpha-tpuv5" ;;
    v6e-16)       echo "v2-alpha-tpuv6e" ;;
    v5litepod-64) echo "v2-alpha-tpuv5-lite" ;;
    v7x-4)        echo "gce-ironwood" ;;
  esac
}

profile_default_zones() {
  case "$1" in
    v5p-8)        echo "us-east5-a" ;;
    v6e-16)       echo "us-central1-a us-east5-a us-east5-b europe-west4-a" ;;
    v5litepod-64) echo "us-east1-b us-central1-a us-west4-a us-east1-c" ;;
    v7x-4)        echo "us-central1-c us-east5-a" ;;
  esac
}

# Build sequential (profile:zone) candidate list
CANDIDATES=()
if [[ "$PROFILE" == "auto" ]]; then
  for p in v5p-8 v6e-16 v5litepod-64; do
    zones_str="${ZONES_OVERRIDE:-$(profile_default_zones "$p")}"
    for z in $zones_str; do
      CANDIDATES+=("${p}:${z}")
    done
  done
else
  zones_str="${ZONES_OVERRIDE:-$(profile_default_zones "$PROFILE")}"
  for z in $zones_str; do
    CANDIDATES+=("${PROFILE}:${z}")
  done
fi

echo "[provision] DeepSeek-V4.1-Flash Cloud TPU provisioning"
echo "  project:            ${PROJECT}"
echo "  name:               ${SLICE_NAME}"
echo "  profile:            ${PROFILE}"
echo "  provisioning-model: ${PROVISIONING_MODEL}"
echo "  candidates:         ${CANDIDATES[*]}"

provision_gce_v7x() {
  local zone="$1"
  local cmd=(
    timeout 300 gcloud beta compute instances create "$SLICE_NAME"
    --project="$PROJECT"
    --zone="$zone"
    --machine-type=tpu7x-standard-4t
    --image-family=ubuntu-accel-2404-amd64-tpu-tpu7x
    --image-project=ubuntu-os-accelerator-images
    --boot-disk-size="$BOOT_DISK_SIZE"
    --boot-disk-type=hyperdisk-balanced
    --scopes=https://www.googleapis.com/auth/cloud-platform
  )
  if [[ "$NETWORK_TAGS" != "none" && -n "$NETWORK_TAGS" ]]; then
    cmd+=(--tags="$NETWORK_TAGS")
  fi
  if [[ "$PROVISIONING_MODEL" == "SPOT" ]]; then
    cmd+=(--provisioning-model=SPOT --instance-termination-action=DELETE)
  elif [[ "$PROVISIONING_MODEL" == "FLEX_START" ]]; then
    cmd+=(--provisioning-model=FLEX_START --max-run-duration="$MAX_RUN_DURATION" --request-valid-for-duration="$VALID_UNTIL_DURATION" --instance-termination-action=DELETE)
  fi
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '  [DRY-RUN]'; printf ' %q' "${cmd[@]}"; echo
    return 0
  fi
  "${cmd[@]}"
}

provision_tpu_vm() {
  local prof="$1"
  local zone="$2"
  local runtime
  runtime="$(profile_runtime "$prof")"

  if [[ "$PROVISIONING_MODEL" == "FLEX_START" ]]; then
    local cmd=(
      timeout 300 gcloud alpha compute tpus queued-resources create "$SLICE_NAME"
      --project="$PROJECT"
      --zone="$zone"
      --node-id="$SLICE_NAME"
      --accelerator-type="$prof"
      --runtime-version="$runtime"
      --provisioning-model=flex-start
      --max-run-duration="$MAX_RUN_DURATION"
      --valid-until-duration="$VALID_UNTIL_DURATION"
    )
    if [[ "$NETWORK_TAGS" != "none" && -n "$NETWORK_TAGS" ]]; then
      cmd+=(--tags="$NETWORK_TAGS")
    fi
    if [[ "$DRY_RUN" == "1" ]]; then
      printf '  [DRY-RUN]'; printf ' %q' "${cmd[@]}"; echo
      return 0
    fi
    if ! "${cmd[@]}"; then
      return 1
    fi
    # Wait up to 180s for QueuedResource to become ACTIVE; delete cleanly if not granted.
    local deadline=$(( $(date +%s) + 180 ))
    while [[ $(date +%s) -lt $deadline ]]; do
      local st
      st="$(timeout 30 gcloud alpha compute tpus queued-resources describe "$SLICE_NAME" \
        --project="$PROJECT" --zone="$zone" --format='value(state.state)' 2>/dev/null || echo "")"
      echo "  [provision] queued-resource ${SLICE_NAME} (${zone}) state=${st:-UNKNOWN}"
      if [[ "$st" == "ACTIVE" ]]; then
        return 0
      fi
      if [[ "$st" == "FAILED" || "$st" == "SUSPENDED" || "$st" == "DELETING" ]]; then
        timeout 60 gcloud alpha compute tpus queued-resources delete "$SLICE_NAME" \
          --project="$PROJECT" --zone="$zone" --force --quiet >/dev/null 2>&1 || true
        return 1
      fi
      sleep 10
    done
    echo "  [provision] queued-resource ${SLICE_NAME} (${zone}) did not reach ACTIVE in 180s; cleaning up..." >&2
    timeout 60 gcloud alpha compute tpus queued-resources delete "$SLICE_NAME" \
      --project="$PROJECT" --zone="$zone" --force --quiet >/dev/null 2>&1 || true
    return 1
  fi

  local cmd=(
    timeout 300 gcloud compute tpus tpu-vm create "$SLICE_NAME"
    --project="$PROJECT"
    --zone="$zone"
    --accelerator-type="$prof"
    --version="$runtime"
    --scopes=https://www.googleapis.com/auth/cloud-platform
  )
  if [[ "$PROVISIONING_MODEL" == "SPOT" ]]; then
    cmd+=(--spot)
  fi
  if [[ "$NETWORK_TAGS" != "none" && -n "$NETWORK_TAGS" ]]; then
    cmd+=(--tags="$NETWORK_TAGS")
  fi
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '  [DRY-RUN]'; printf ' %q' "${cmd[@]}"; echo
    return 0
  fi
  "${cmd[@]}"
}

CHOSEN_PROFILE=""
CHOSEN_ZONE=""

for cand in "${CANDIDATES[@]}"; do
  prof="${cand%%:*}"
  zone="${cand#*:}"
  echo "[provision] Trying profile=${prof} zone=${zone} (${PROVISIONING_MODEL})..."
  if [[ "$prof" == "v7x-4" ]]; then
    if provision_gce_v7x "$zone"; then
      CHOSEN_PROFILE="$prof"
      CHOSEN_ZONE="$zone"
      break
    fi
  else
    if provision_tpu_vm "$prof" "$zone"; then
      CHOSEN_PROFILE="$prof"
      CHOSEN_ZONE="$zone"
      break
    fi
  fi
  echo "[provision] Zone ${zone} (${prof}) unavailable; falling back to next candidate..." >&2
done

if [[ -z "$CHOSEN_ZONE" ]]; then
  echo "ERROR: All candidate profiles/zones exhausted without capacity." >&2
  exit 1
fi

echo ""
echo "[provision] SUCCESS: name=${SLICE_NAME} profile=${CHOSEN_PROFILE} zone=${CHOSEN_ZONE} project=${PROJECT}"

if [[ "$DRY_RUN" != "1" ]]; then
  if [[ "$CHOSEN_PROFILE" == "v7x-4" ]]; then
    EXT_IP="$(timeout 30 gcloud compute instances describe "$SLICE_NAME" \
      --project="$PROJECT" --zone="$CHOSEN_ZONE" \
      --format='value(networkInterfaces[0].accessConfigs[0].natIP)' 2>/dev/null || echo "")"
  else
    EXT_IP="$(timeout 30 gcloud compute tpus tpu-vm describe "$SLICE_NAME" \
      --project="$PROJECT" --zone="$CHOSEN_ZONE" \
      --format='value(networkEndpoints[0].accessConfig.externalIp)' 2>/dev/null || echo "")"
  fi
  echo "  worker-0 external IP: ${EXT_IP:-<none>}"
fi

echo "  next (bootstrap): ${SCRIPT_DIR}/bootstrap.sh --name ${SLICE_NAME} --zone ${CHOSEN_ZONE} --project ${PROJECT} --profile ${CHOSEN_PROFILE}"
echo "  next (teardown):  ${SCRIPT_DIR}/teardown.sh --name ${SLICE_NAME} --zone ${CHOSEN_ZONE} --project ${PROJECT} --profile ${CHOSEN_PROFILE}"

if [[ "$RUN_BOOTSTRAP" == "1" ]]; then
  boot_args=(
    --name "$SLICE_NAME"
    --zone "$CHOSEN_ZONE"
    --project "$PROJECT"
    --profile "$CHOSEN_PROFILE"
  )
  if [[ "$DRY_RUN" == "1" ]]; then
    boot_args+=(--dry-run)
  fi
  if [[ ${#BOOTSTRAP_EXTRA_ARGS[@]} -gt 0 ]]; then
    boot_args+=("${BOOTSTRAP_EXTRA_ARGS[@]}")
  fi
  exec "${SCRIPT_DIR}/bootstrap.sh" "${boot_args[@]}"
fi
