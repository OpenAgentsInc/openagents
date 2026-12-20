#!/usr/bin/env bash
# Provision a Google Cloud Confidential GPU VM (Intel TDX H100 or AMD SEV RTX PRO 6000)
# with strict sequential multi-zone fallback and automatic guest-side TEE verification.
#
# Usage:
#   scripts/gcp-confidential-gpu/provision.sh --name oa-conf-h100-us-1
#   scripts/gcp-confidential-gpu/provision.sh --profile g4-sev --zones "us-south1-a us-south1-b" --name oa-conf-g4-dallas-1
#   scripts/gcp-confidential-gpu/provision.sh --profile auto --name oa-conf-gpu-1 --bootstrap
#   scripts/gcp-confidential-gpu/provision.sh --dry-run --profile h100-tdx --name test-vm
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
PROFILE="h100-tdx"
ENGINE="qwen4" # qwen4 | inkling | inkling-dual | co-resident
MODEL_VARIANT=""
INSTANCE_NAME=""
ZONES_OVERRIDE=""
PROVISIONING_MODEL="FLEX_START"
MAX_RUN_DURATION="604800s"
REQUEST_VALID_FOR="90s"
BOOT_DISK_SIZE="200GB"
NETWORK_TAGS="oa-conf-gpu-https"
IMAGE_FAMILY="ubuntu-2404-lts-amd64"
IMAGE_PROJECT="ubuntu-os-cloud"
DRY_RUN="0"
RUN_BOOTSTRAP="0"
MANAGED_RENEW="0"
CLEANUP_ON_FAILURE="0"
BOOTSTRAP_EXTRA_ARGS=()

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/provision.sh [options] [-- <bootstrap.sh args>]

Options:
  --name NAME                  Instance name (default: oa-conf-<profile>-<YYYYMMDD-HHMM>)
  --project PROJECT            GCP project ID (default: openagentsgemini)
  --profile PROFILE            h100-tdx | g4-sev | auto (default: h100-tdx)
                                 h100-tdx : a3-highgpu-1g  (Intel TDX + 1x H100 80GB)
                                 g4-sev   : g4-standard-48 (AMD SEV + 1x RTX PRO 6000 96GB)
                                 auto     : tries US h100-tdx zones, then US g4-sev zones
  --engine ENGINE              qwen4 (default) | inkling | inkling-dual | co-resident
  --model-variant VARIANT      blackwell-nvfp4 | q4km-v15 | q4km | iq2xs | inkling-mini | inkling-base | inkling-dual
  --zones "z1 z2 ..."          Space-separated zone list override
  --tags TAGS                  Comma-separated GCE firewall tags (default: oa-conf-gpu-https; "none" to omit)
  --provisioning-model MODEL   FLEX_START | SPOT (default: FLEX_START)
  --max-run-duration DUR       VM lifetime cap (default: 604800s = 7 days; FLEX_START max 7d)
  --request-valid-for DUR      FLEX_START queue wait per zone (90s..7200s, default: 90s)
  --boot-disk-size SIZE        Boot disk size (default: 200GB)
  --bootstrap                  Immediately run bootstrap.sh on the provisioned VM
  --managed-renew              Attach managed_renew=true label for oa-conf-gpu-renew controller
  --cleanup-on-failure         Delete the provisioned VM if SSH or bootstrap fails
  --dry-run                    Print gcloud commands without provisioning
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)               INSTANCE_NAME="$2"; shift 2 ;;
    --project)            PROJECT="$2"; shift 2 ;;
    --profile)            PROFILE="$2"; shift 2 ;;
    --engine)             ENGINE="$2"; shift 2 ;;
    --model-variant)      MODEL_VARIANT="$2"; shift 2 ;;
    --zones)              ZONES_OVERRIDE="$2"; shift 2 ;;
    --tags)               NETWORK_TAGS="$2"; shift 2 ;;
    --provisioning-model) PROVISIONING_MODEL="$2"; shift 2 ;;
    --max-run-duration)   MAX_RUN_DURATION="$2"; shift 2 ;;
    --request-valid-for)  REQUEST_VALID_FOR="$2"; shift 2 ;;
    --boot-disk-size)     BOOT_DISK_SIZE="$2"; shift 2 ;;
    --bootstrap)          RUN_BOOTSTRAP="1"; shift ;;
    --managed-renew)      MANAGED_RENEW="1"; shift ;;
    --cleanup-on-failure) CLEANUP_ON_FAILURE="1"; shift ;;
    --dry-run)            DRY_RUN="1"; shift ;;
    -h|--help)            usage; exit 0 ;;
    --)                   shift; BOOTSTRAP_EXTRA_ARGS=("$@"); break ;;
    *)                    echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ "$PROVISIONING_MODEL" != "FLEX_START" && "$PROVISIONING_MODEL" != "SPOT" ]]; then
  echo "ERROR: --provisioning-model must be FLEX_START or SPOT (got: $PROVISIONING_MODEL)" >&2
  exit 2
fi

case "$ENGINE" in
  qwen4|inkling|inkling-dual|co-resident|deepseek-maya|glimmer) ;;
  *) echo "ERROR: --engine must be qwen4, inkling, inkling-dual, co-resident, deepseek-maya, or glimmer (got: $ENGINE)" >&2; exit 2 ;;
esac

if [[ -n "$MODEL_VARIANT" ]]; then
  case "$MODEL_VARIANT" in
    blackwell-nvfp4|q4km-v15|q4km|iq2xs|inkling-mini|inkling-base|inkling-dual|maya-s-1214|glimmer-nvfp4|glimmer-fq4) ;;
    *) echo "ERROR: --model-variant must be blackwell-nvfp4, q4km-v15, q4km, iq2xs, inkling-mini, inkling-base, inkling-dual, maya-s-1214, glimmer-nvfp4, or glimmer-fq4 (got: $MODEL_VARIANT)" >&2; exit 2 ;;
  esac
fi

if [[ -z "$INSTANCE_NAME" ]]; then
  INSTANCE_NAME="oa-conf-${PROFILE}-$(date -u +%Y%m%d-%H%M)"
fi

# Build ordered list of "<profile>:<zone>" candidates.
# Strictly sequential: stops on the FIRST zone that succeeds (never leaks duplicate VMs).
CANDIDATES=()
case "$PROFILE" in
  h100-tdx)
    zones="${ZONES_OVERRIDE:-us-central1-a us-east5-a europe-west4-c}"
    for z in $zones; do CANDIDATES+=("h100-tdx:$z"); done
    ;;
  g4-sev)
    zones="${ZONES_OVERRIDE:-us-south1-a us-south1-b us-central1-b us-central1-c us-central1-f us-east5-a us-east5-b us-east5-c us-east1-b us-east1-d us-east4-b us-east4-c us-west3-a us-west4-a us-west1-a asia-northeast1-b}"
    for z in $zones; do CANDIDATES+=("g4-sev:$z"); done
    ;;
  auto)
    if [[ -n "$ZONES_OVERRIDE" ]]; then
      echo "ERROR: --zones cannot be combined with --profile auto (pick h100-tdx or g4-sev)" >&2
      exit 2
    fi
    for z in us-central1-a us-east5-a; do CANDIDATES+=("h100-tdx:$z"); done
    for z in us-south1-a us-south1-b us-central1-b us-central1-c us-central1-f us-east5-a us-east5-b us-east5-c us-east1-b us-east1-d us-west3-a us-west4-a us-west1-a; do
      CANDIDATES+=("g4-sev:$z")
    done
    ;;
  *)
    echo "ERROR: unknown --profile '$PROFILE' (expected h100-tdx, g4-sev, or auto)" >&2
    exit 2
    ;;
esac

WINNING_ZONE=""
WINNING_PROFILE=""

for entry in "${CANDIDATES[@]}"; do
  cand_profile="${entry%%:*}"
  cand_zone="${entry#*:}"

  if [[ "$cand_profile" == "h100-tdx" ]]; then
    machine_type="a3-highgpu-1g"
    conf_type="TDX"
    boot_disk_type="pd-balanced"
  else
    machine_type="g4-standard-48"
    conf_type="SEV"
    boot_disk_type="hyperdisk-balanced"
  fi

  labels="purpose=confidential-inference,owner=openagents,profile=${cand_profile},engine=${ENGINE}"
  if [[ -n "$MODEL_VARIANT" ]]; then
    labels="${labels},model_variant=${MODEL_VARIANT}"
  fi
  if [[ "$MANAGED_RENEW" == "1" ]]; then
    labels="${labels},managed_renew=true"
  fi

  cmd=(
    gcloud beta compute instances create "$INSTANCE_NAME"
    --project="$PROJECT"
    --zone="$cand_zone"
    --machine-type="$machine_type"
    --confidential-compute-type="$conf_type"
    --provisioning-model="$PROVISIONING_MODEL"
    --max-run-duration="$MAX_RUN_DURATION"
    --instance-termination-action=DELETE
    --maintenance-policy=TERMINATE
    --no-restart-on-failure
    --boot-disk-type="$boot_disk_type"
    --boot-disk-size="$BOOT_DISK_SIZE"
    --image-family="$IMAGE_FAMILY"
    --image-project="$IMAGE_PROJECT"
    --shielded-secure-boot
    --scopes=cloud-platform
    --labels="$labels"
  )

  if [[ -n "$NETWORK_TAGS" && "$NETWORK_TAGS" != "none" ]]; then
    cmd+=(--tags="$NETWORK_TAGS")
  fi

  if [[ "$PROVISIONING_MODEL" == "FLEX_START" ]]; then
    cmd+=(--request-valid-for-duration="$REQUEST_VALID_FOR")
  fi

  echo "[provision] Trying ${cand_profile} (${machine_type}, ${conf_type}, ${PROVISIONING_MODEL}, ${MAX_RUN_DURATION}) in ${cand_zone}..."
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '  DRY-RUN:'
    printf ' %q' "${cmd[@]}"
    printf '\n'
    continue
  fi

  if "${cmd[@]}"; then
    WINNING_ZONE="$cand_zone"
    WINNING_PROFILE="$cand_profile"
    echo "[provision] SUCCESS: ${INSTANCE_NAME} is RUNNING in ${WINNING_ZONE} (${WINNING_PROFILE})."
    break
  else
    echo "[provision] Unavailable in ${cand_zone}; moving to next candidate..." >&2
  fi
done

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[provision] Dry-run complete (${#CANDIDATES[@]} candidate(s) shown)."
  exit 0
fi

if [[ -z "$WINNING_ZONE" ]]; then
  echo "ERROR: No capacity fulfilled across ${#CANDIDATES[@]} candidate zone(s)." >&2
  exit 1
fi

echo "[provision] Verifying GCE metadata..."
gcloud compute instances describe "$INSTANCE_NAME" \
  --project="$PROJECT" \
  --zone="$WINNING_ZONE" \
  --format="yaml(name,zone,machineType,status,creationTimestamp,confidentialInstanceConfig,scheduling,guestAccelerators,networkInterfaces[0].accessConfigs[0].natIP,networkInterfaces[0].networkIP)"

echo "[provision] Waiting for SSH & verifying guest-side TEE + GPU PCIe..."
ssh_ok=0
for attempt in 1 2 3 4 5; do
  if gcloud compute ssh "$INSTANCE_NAME" \
      --project="$PROJECT" \
      --zone="$WINNING_ZONE" \
      --tunnel-through-iap \
      --ssh-flag="-o StrictHostKeyChecking=no" \
      --ssh-flag="-o ConnectTimeout=15" \
      --command='uname -a && (ls -la /dev/tdx* 2>/dev/null || true) && sudo dmesg | grep -i -E "tdx|sev|confidential" | head -n 8 && lspci | grep -i nvidia'; then
    ssh_ok=1
    break
  fi
  echo "[provision] SSH attempt ${attempt}/5 not ready yet (TDX/SEV encrypted RAM init takes ~30-60s); retrying in 15s..."
  sleep 15
done

if [[ "$ssh_ok" != "1" ]]; then
  echo "WARNING: Instance is RUNNING in ${WINNING_ZONE} but SSH did not respond within 5 attempts." >&2
  if [[ "$CLEANUP_ON_FAILURE" == "1" ]]; then
    echo "[provision] --cleanup-on-failure set; deleting failed instance ${INSTANCE_NAME} (${WINNING_ZONE})..." >&2
    gcloud compute instances delete "$INSTANCE_NAME" --project="$PROJECT" --zone="$WINNING_ZONE" --quiet || true
  fi
  exit 1
fi

if [[ "$RUN_BOOTSTRAP" == "1" ]]; then
  script_dir="$(cd "$(dirname "$0")" && pwd)"
  bootstrap_cmd=(
    "${script_dir}/bootstrap.sh"
    --name "$INSTANCE_NAME"
    --zone "$WINNING_ZONE"
    --project "$PROJECT"
    --profile "$WINNING_PROFILE"
    --engine "$ENGINE"
  )
  if [[ -n "$MODEL_VARIANT" ]]; then
    bootstrap_cmd+=(--model-variant "$MODEL_VARIANT")
  fi
  if [[ "${#BOOTSTRAP_EXTRA_ARGS[@]}" -gt 0 ]]; then
    bootstrap_cmd+=("${BOOTSTRAP_EXTRA_ARGS[@]}")
  fi
  if ! "${bootstrap_cmd[@]}"; then
    echo "ERROR: bootstrap.sh failed on ${INSTANCE_NAME} (${WINNING_ZONE})." >&2
    if [[ "$CLEANUP_ON_FAILURE" == "1" ]]; then
      echo "[provision] --cleanup-on-failure set; deleting unbootstrapped instance ${INSTANCE_NAME} (${WINNING_ZONE})..." >&2
      gcloud compute instances delete "$INSTANCE_NAME" --project="$PROJECT" --zone="$WINNING_ZONE" --quiet || true
    fi
    exit 1
  fi
fi
