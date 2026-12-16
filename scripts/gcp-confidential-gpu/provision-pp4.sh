#!/usr/bin/env bash
# Provision an atomic 4-VM Google Cloud Confidential GPU pipeline gang (PP=4)
# for lossless DeepSeek-V4.1-Flash-1214 (`oa-conf-ds41-g4-{0..3}` or `oa-conf-ds41-h100-{0..3}`).
#
# Security & Topology Invariants (#14714):
#   - All 4 stages allocate in the SAME zone for <90us internal gVNIC RA-TLS hops.
#   - Atomic rollback: if < 4 VMs allocate in a candidate zone, any partial VMs
#     created in that zone are immediately deleted before trying the next zone
#     (0 orphaned VMs).
#   - Stage 0 gets external IP + `--tags=oa-conf-gpu-https` (for zero-log Caddy TLS :443).
#   - Stages 1..3 get `--no-address` and NO public ingress firewall tags (0 public IPs,
#     0 public ports; outbound apt/GCS via regional Cloud NAT, admin via IAP SSH).
#
# Usage:
#   scripts/gcp-confidential-gpu/provision-pp4.sh --prefix oa-conf-ds41-g4 --profile g4-sev
#   scripts/gcp-confidential-gpu/provision-pp4.sh --prefix oa-conf-ds41-h100 --profile h100-tdx
#   scripts/gcp-confidential-gpu/provision-pp4.sh --profile auto --out-env /tmp/pp4.env
#   scripts/gcp-confidential-gpu/provision-pp4.sh --dry-run --prefix oa-conf-ds41-g4 --profile g4-sev
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
PROFILE="auto" # g4-sev | h100-tdx | auto
PREFIX=""
ZONES_OVERRIDE=""
PROVISIONING_MODEL="FLEX_START"
MAX_RUN_DURATION="604800s"
REQUEST_VALID_FOR="90s"
BOOT_DISK_SIZE="200GB"
SCRATCH_DISK_GB="350"
IMAGE_FAMILY="ubuntu-2404-lts-amd64"
IMAGE_PROJECT="ubuntu-os-cloud"
STAGE0_TAGS="oa-conf-gpu-https"
OUT_ENV=""
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/provision-pp4.sh [options]

Options:
  --prefix PREFIX              4-VM name prefix (<PREFIX>-0 .. <PREFIX>-3)
  --profile PROFILE            auto (default) | g4-sev (4x g4-standard-48) | h100-tdx (4x a3-highgpu-1g)
  --project PROJECT            GCP project ID (default: openagentsgemini)
  --zones "z1 z2 ..."          Space-separated zone candidate list override (for g4-sev or h100-tdx)
  --provisioning-model MODEL   FLEX_START (default) | SPOT
  --max-run-duration DUR       VM lifetime cap (default: 604800s = 7 days)
  --request-valid-for DUR      FLEX_START queue wait per VM (default: 90s)
  --boot-disk-size SIZE        Boot disk size (default: 200GB)
  --scratch-disk-gb GB         Auto-delete scratch disk size when no bundled NVMe (default: 350; 0 to skip)
  --stage0-tags TAGS           Network tags for Stage 0 ingress (default: oa-conf-gpu-https)
  --out-env PATH               Optional path to write resolved gang env metadata
  --dry-run                    Print commands without creating VMs
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix)             PREFIX="$2"; shift 2 ;;
    --profile)            PROFILE="$2"; shift 2 ;;
    --project)            PROJECT="$2"; shift 2 ;;
    --zones)              ZONES_OVERRIDE="$2"; shift 2 ;;
    --provisioning-model) PROVISIONING_MODEL="$2"; shift 2 ;;
    --max-run-duration)   MAX_RUN_DURATION="$2"; shift 2 ;;
    --request-valid-for)  REQUEST_VALID_FOR="$2"; shift 2 ;;
    --boot-disk-size)     BOOT_DISK_SIZE="$2"; shift 2 ;;
    --scratch-disk-gb)    SCRATCH_DISK_GB="$2"; shift 2 ;;
    --stage0-tags)        STAGE0_TAGS="$2"; shift 2 ;;
    --out-env)            OUT_ENV="$2"; shift 2 ;;
    --dry-run)            DRY_RUN="1"; shift ;;
    -h|--help)            usage; exit 0 ;;
    *)                    echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

CANDIDATES=()
case "$PROFILE" in
  g4-sev)
    zones="${ZONES_OVERRIDE:-us-east5-a us-east5-b us-east5-c us-south1-a us-south1-b us-central1-b us-central1-c us-central1-f us-east1-b us-east1-d us-west1-a us-west1-b us-west1-c us-east4-b us-east4-c us-west4-a us-west3-a europe-west4-a europe-west4-b europe-west4-c}"
    for z in $zones; do CANDIDATES+=("g4-sev:$z"); done
    ;;
  h100-tdx)
    zones="${ZONES_OVERRIDE:-us-east5-a us-central1-a europe-west4-c}"
    for z in $zones; do CANDIDATES+=("h100-tdx:$z"); done
    ;;
  auto)
    if [[ -n "$ZONES_OVERRIDE" ]]; then
      for entry in $ZONES_OVERRIDE; do
        if [[ "$entry" == *:* ]]; then
          CANDIDATES+=("$entry")
        else
          echo "ERROR: --zones with --profile auto requires '<profile>:<zone>' entries (got: $entry)" >&2
          exit 2
        fi
      done
    else
      for z in us-east5-a us-east5-b us-east5-c us-south1-a us-south1-b us-central1-b us-central1-c us-central1-f us-east1-b us-east1-d us-west1-a us-west1-b us-west1-c; do
        CANDIDATES+=("g4-sev:$z")
      done
      for z in us-east5-a us-central1-a europe-west4-c; do
        CANDIDATES+=("h100-tdx:$z")
      done
    fi
    ;;
  *)
    echo "ERROR: --profile must be auto, g4-sev, or h100-tdx (got: $PROFILE)" >&2
    exit 2
    ;;
esac

WINNING_ZONE=""
WINNING_PROFILE=""
WINNING_PREFIX=""

for entry in "${CANDIDATES[@]}"; do
  cand_profile="${entry%%:*}"
  cand_zone="${entry#*:}"

  if [[ "$cand_profile" == "h100-tdx" ]]; then
    machine_type="a3-highgpu-1g"
    conf_type="TDX"
    boot_disk_type="pd-balanced"
    cand_prefix="${PREFIX:-oa-conf-ds41-h100}"
  else
    machine_type="g4-standard-48"
    conf_type="SEV"
    boot_disk_type="hyperdisk-balanced"
    cand_prefix="${PREFIX:-oa-conf-ds41-g4}"
  fi

  echo "[provision-pp4] Trying 4x ${machine_type} (${conf_type}, ${PROVISIONING_MODEL}) in ${cand_zone} (prefix=${cand_prefix})..."
  created_in_zone=()
  zone_ok="1"

  for stage in 0 1 2 3; do
    vm_name="${cand_prefix}-${stage}"
    labels="purpose=confidential-inference,owner=openagents,profile=${cand_profile},engine=deepseek-pp4,pp-stage=${stage}"

    cmd=(
      gcloud beta compute instances create "$vm_name"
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

    if [[ "$cand_profile" == "g4-sev" && "${SCRATCH_DISK_GB}" -gt 0 ]]; then
      cmd+=(--create-disk="auto-delete=yes,size=${SCRATCH_DISK_GB}GB,type=${boot_disk_type},device-name=ephemeral-engram")
    fi

    if [[ "$stage" == "0" ]]; then
      if [[ -n "$STAGE0_TAGS" && "$STAGE0_TAGS" != "none" ]]; then
        cmd+=(--tags="$STAGE0_TAGS")
      fi
    else
      # Stages 1..3 strictly have zero external IP and zero public firewall tags.
      cmd+=(--no-address)
    fi

    if [[ "$PROVISIONING_MODEL" == "FLEX_START" ]]; then
      cmd+=(--request-valid-for-duration="$REQUEST_VALID_FOR")
    fi

    if [[ "$DRY_RUN" == "1" ]]; then
      printf '  DRY-RUN [stage %d]:' "$stage"
      printf ' %q' "${cmd[@]}"
      printf '\n'
      continue
    fi

    existing_status="$(gcloud compute instances describe "$vm_name" --project="$PROJECT" --zone="$cand_zone" --format='value(status)' 2>/dev/null || true)"
    if [[ "$existing_status" == "RUNNING" ]]; then
      echo "[provision-pp4] Stage ${stage} (${vm_name}) already RUNNING in ${cand_zone}."
      created_in_zone+=("$vm_name")
      continue
    fi

    if "${cmd[@]}"; then
      created_in_zone+=("$vm_name")
      echo "[provision-pp4] Allocated stage ${stage}/${vm_name} in ${cand_zone}."
    else
      echo "[provision-pp4] Stage ${stage} (${vm_name}) unavailable in ${cand_zone}; rolling back partial gang..." >&2
      zone_ok="0"
      break
    fi
  done

  if [[ "$DRY_RUN" == "1" ]]; then
    continue
  fi

  if [[ "$zone_ok" == "1" && "${#created_in_zone[@]}" -eq 4 ]]; then
    WINNING_ZONE="$cand_zone"
    WINNING_PROFILE="$cand_profile"
    WINNING_PREFIX="$cand_prefix"
    echo "[provision-pp4] SUCCESS: All 4 stages (${WINNING_PREFIX}-0..3) RUNNING in ${WINNING_ZONE} (${WINNING_PROFILE})."
    break
  fi

  if [[ "${#created_in_zone[@]}" -gt 0 ]]; then
    echo "[provision-pp4] Deleting ${#created_in_zone[@]} partial VM(s) in ${cand_zone}: ${created_in_zone[*]}" >&2
    gcloud compute instances delete "${created_in_zone[@]}" \
      --project="$PROJECT" \
      --zone="$cand_zone" \
      --quiet || true
  fi
done

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[provision-pp4] Dry-run complete."
  exit 0
fi

if [[ -z "$WINNING_ZONE" ]]; then
  echo "ERROR: Could not allocate a complete 4-VM gang across ${#CANDIDATES[@]} candidate(s)." >&2
  exit 1
fi

WINNING_REGION="${WINNING_ZONE%-*}"
# Ensure Cloud NAT exists on default VPC in WINNING_REGION so --no-address Stages 1..3 have outbound apt/GCS access.
EXISTING_ROUTER="$(gcloud compute routers list --project="$PROJECT" --regions="$WINNING_REGION" --filter="network~default" --format='value(name)' | head -n 1 || true)"
if [[ -z "$EXISTING_ROUTER" ]]; then
  echo "[provision-pp4] Creating Cloud Router + Cloud NAT in ${WINNING_REGION} for --no-address stages..."
  gcloud compute routers create "oa-pp4-router-${WINNING_REGION}" --project="$PROJECT" --region="$WINNING_REGION" --network=default
  gcloud compute routers nats create "oa-pp4-nat-${WINNING_REGION}" \
    --project="$PROJECT" \
    --region="$WINNING_REGION" \
    --router="oa-pp4-router-${WINNING_REGION}" \
    --nat-all-subnet-ip-ranges \
    --auto-allocate-nat-external-ips
fi

STAGE0_NAT_IP="$(gcloud compute instances describe "${WINNING_PREFIX}-0" --project="$PROJECT" --zone="$WINNING_ZONE" --format='value(networkInterfaces[0].accessConfigs[0].natIP)')"
STAGE_INTERNAL_IPS=()
for stage in 0 1 2 3; do
  vm_name="${WINNING_PREFIX}-${stage}"
  int_ip="$(gcloud compute instances describe "$vm_name" --project="$PROJECT" --zone="$WINNING_ZONE" --format='value(networkInterfaces[0].networkIP)')"
  ext_ip="$(gcloud compute instances describe "$vm_name" --project="$PROJECT" --zone="$WINNING_ZONE" --format='value(networkInterfaces[0].accessConfigs[0].natIP)')"
  if [[ "$stage" != "0" && -n "$ext_ip" ]]; then
    echo "ERROR: Stage ${stage} (${vm_name}) unexpectedly has external IP ${ext_ip}!" >&2
    exit 1
  fi
  STAGE_INTERNAL_IPS+=("$int_ip")
  echo "[provision-pp4] Stage ${stage} (${vm_name}): internal=${int_ip} external=${ext_ip:-NONE}"
done

echo "[provision-pp4] Waiting for IAP SSH & verifying guest TEE + NVIDIA GPU PCIe on all 4 stages..."
for stage in 0 1 2 3; do
  vm_name="${WINNING_PREFIX}-${stage}"
  ssh_ok="0"
  for attempt in 1 2 3 4 5 6; do
    if gcloud compute ssh "$vm_name" \
        --project="$PROJECT" \
        --zone="$WINNING_ZONE" \
        --tunnel-through-iap \
        --ssh-flag="-o StrictHostKeyChecking=no" \
        --ssh-flag="-o ConnectTimeout=15" \
        --command='uname -r && (ls -la /dev/tdx* 2>/dev/null || true) && sudo dmesg | grep -i -E "tdx|sev|confidential" | head -n 5 && lspci | grep -i nvidia'; then
      ssh_ok="1"
      break
    fi
    echo "[provision-pp4] SSH attempt ${attempt}/6 on ${vm_name} not ready yet; retrying in 15s..."
    sleep 15
  done
  if [[ "$ssh_ok" != "1" ]]; then
    echo "ERROR: SSH verification timed out on ${vm_name} (${WINNING_ZONE})." >&2
    exit 1
  fi
done

if [[ -n "$OUT_ENV" ]]; then
  cat >"$OUT_ENV" <<EOF
PP4_PROJECT=${PROJECT}
PP4_PROFILE=${WINNING_PROFILE}
PP4_PREFIX=${WINNING_PREFIX}
PP4_ZONE=${WINNING_ZONE}
PP4_REGION=${WINNING_REGION}
PP4_STAGE0_NAT_IP=${STAGE0_NAT_IP}
PP4_STAGE0_URL=https://${STAGE0_NAT_IP//./-}.sslip.io
PP4_STAGE0_IP=${STAGE_INTERNAL_IPS[0]}
PP4_STAGE1_IP=${STAGE_INTERNAL_IPS[1]}
PP4_STAGE2_IP=${STAGE_INTERNAL_IPS[2]}
PP4_STAGE3_IP=${STAGE_INTERNAL_IPS[3]}
EOF
  echo "[provision-pp4] Wrote gang metadata to ${OUT_ENV}"
fi
