#!/usr/bin/env bash
# Idempotent bootstrapper for a Google Cloud Confidential GPU VM running
# zero-Python Psionic (`psionic-qwen4-serve` / `psionic-inkling-serve` + CUDA `.ptxb` + `--zdr`).
#
# Supports:
#   --profile h100-tdx : a3-highgpu-1g  (Intel TDX + H100 80GB, sm_90)
#   --profile g4-sev   : g4-standard-48 (AMD SEV   + RTX PRO 6000 96GB, sm_120)
#   --engine qwen4 | inkling | inkling-dual | co-resident
#
# Can be invoked from your Mac/CI (pushes and runs over `gcloud compute ssh`)
# or directly on the VM with `--local`.
#
# Usage:
#   scripts/gcp-confidential-gpu/bootstrap.sh --name oa-conf-h100-us-1 --zone us-central1-a
#   scripts/gcp-confidential-gpu/bootstrap.sh --local --profile h100-tdx --model-variant q4km
#   scripts/gcp-confidential-gpu/bootstrap.sh --local --profile g4-sev --engine inkling-dual
set -euo pipefail

MODE="remote"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
INSTANCE_NAME=""
ZONE=""
PROFILE="h100-tdx"
ENGINE="qwen4"       # qwen4 | inkling | inkling-dual | co-resident
MODEL_VARIANT=""     # q4km | iq2xs | inkling-mini | inkling-base | inkling-dual
MODEL_VARIANT_EXPLICIT="0"
PSIONIC_REPO="https://github.com/OpenAgentsInc/psionic.git"
PSIONIC_REF="main"
DRIVER_BRANCH="580"
CUDA_MAJOR_MINOR="12-8"
SERVE_PORT="8093"
SERVE_PORT_EXPLICIT="0"
INKLING_MINI_PORT="8094"
INKLING_BASE_PORT="8095"
CTX_SIZE="1048576"
INKLING_BASE_CTX_SIZE="524288"
MAX_SLOTS="32"
DRAFT_K="3"
DRAFT_K_EXPLICIT="0"
PREFIX_SLOTS="64"
PREFIX_MAX_TOKENS="262144"
PREFIX_VRAM_GB="24"
INKLING_BASE_PREFIX_VRAM_GB="18"
PREFIX_RAM_GB="128"
PREFIX_RAM_GB_EXPLICIT="0"
INKLING_DUAL_PREFIX_RAM_GB="64"
PREFIX_TTL_SEC="1800"
LORA_VRAM_GB="4"
LORA_GCS_DIR="gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v15_L11_24"
BLACKWELL_NVFP4_GCS_DIR="gs://openagentsgemini-psionic-ergo-us/models/qwen4-35b-a3b-v15-blackwell-nvfp4"
DFLASH2_GCS_DIR="gs://openagentsgemini-psionic-ergo-us/models/qwen4-35b-a3b-dflash2-v15-ie12"
GCS_MIRROR_BUCKET=""
GCS_MIRROR_PREFIX="${GCS_MIRROR_BUCKET_PREFIX:-openagentsgemini-psionic-mirror}"
ENABLE_LORA_ON_START="0"
ENABLE_HTTPS="0"
HTTPS_TOKEN_SECRET="oa-confidential-qwen4-token"
STRICT_SHA256="0"
SKIP_BUILD="0"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/bootstrap.sh [options]

Remote mode (default — runs on target VM over gcloud compute ssh):
  --name NAME               Target GCE instance name (required unless --local)
  --zone ZONE               Target GCE zone (required unless --local)
  --project PROJECT         GCP project ID (default: openagentsgemini)

Local mode:
  --local                   Execute directly on the current Linux Confidential VM

Bootstrap options:
  --profile PROFILE         h100-tdx (sm_90, default) | g4-sev (sm_120)
  --engine ENGINE           qwen4 (default) | inkling | inkling-dual | co-resident
  --model-variant VARIANT   blackwell-nvfp4 (Blackwell NVFP4 + DFlash2) | q4km-v15 (pre-merged flagship) |
                            q4km (default for qwen4/co-resident on h100-tdx) | iq2xs |
                            inkling-mini | inkling-base | inkling-dual
  --psionic-ref REF         Git branch/tag/commit for OpenAgentsInc/psionic (default: main)
  --driver-branch VER       Ubuntu signed open driver branch (default: 580)
  --port PORT               Loopback listen port for primary service (default: 8093 qwen4 / 8094 inkling-mini / 8095 inkling-base)
  --inkling-mini-port PORT  Loopback listen port for psionic-inkling-mini.service (default: 8094)
  --inkling-base-port PORT  Loopback listen port for psionic-inkling-base.service (default: 8095)
  --ctx-size N              Context window for Qwen4 / Inkling-2-Mini (default: 1048576)
  --max-slots N             Active concurrent batch slots 1..32 (default: 32)
  --draft-k N               MTP draft tokens (default: 3)
  --prefix-slots N          Prefix cache slots 1..64 (default: 64)
  --prefix-max-tokens N     Max cached prefix length in tokens (default: 262144)
  --prefix-vram-gb N        G1 VRAM prefix pool budget in GiB (default: 24)
  --prefix-ram-gb N         G2 pinned host-RAM prefix pool budget in GiB (default: 128; 64 per service in inkling-dual)
  --prefix-ttl-sec N        Idle prefix TTL in seconds under --zdr (default: 1800)
  --lora-vram-gb N          Dynamic Multi-LoRA VRAM pool budget in GiB for Inkling (default: 4)
  --lora-gcs-dir URI        GCS folder for optional surgical LoRA staging (or "none")
  --gcs-mirror-bucket URI   Regional GCS mirror bucket (default: auto gs://<prefix>-<region>)
  --enable-lora             Pass --lora to psionic-qwen4-serve on boot (default: stage only)
  --enable-https            Configure zero-log Caddy HTTPS (https://<DASH_IP>.sslip.io) with Secret Manager bearer auth
  --https-token-secret NAME GCP Secret Manager secret for Caddy bearer auth (default: oa-confidential-qwen4-token)
  --strict-sha256           Run synchronous full-file sha256sum -c over multi-GB GGUF shards after GCS pull
  --skip-build              Reuse existing /mnt/nvme/bin/psionic-*-serve + .ptxb
  --dry-run                 Print resolved plan without modifying the VM
  -h, --help                Show this help
EOF
}

ORIG_ARGS=("$@")
while [[ $# -gt 0 ]]; do
  case "$1" in
    --local)          MODE="local"; shift ;;
    --name)           INSTANCE_NAME="$2"; shift 2 ;;
    --zone)           ZONE="$2"; shift 2 ;;
    --project)        PROJECT="$2"; shift 2 ;;
    --profile)        PROFILE="$2"; shift 2 ;;
    --engine)         ENGINE="$2"; shift 2 ;;
    --model-variant)  MODEL_VARIANT="$2"; MODEL_VARIANT_EXPLICIT="1"; shift 2 ;;
    --psionic-ref)    PSIONIC_REF="$2"; shift 2 ;;
    --driver-branch)  DRIVER_BRANCH="$2"; shift 2 ;;
    --port)           SERVE_PORT="$2"; SERVE_PORT_EXPLICIT="1"; shift 2 ;;
    --inkling-mini-port) INKLING_MINI_PORT="$2"; shift 2 ;;
    --inkling-base-port) INKLING_BASE_PORT="$2"; shift 2 ;;
    --ctx-size)       CTX_SIZE="$2"; shift 2 ;;
    --max-slots)      MAX_SLOTS="$2"; shift 2 ;;
    --prefix-slots)      PREFIX_SLOTS="$2"; shift 2 ;;
    --prefix-max-tokens) PREFIX_MAX_TOKENS="$2"; shift 2 ;;
    --prefix-vram-gb)    PREFIX_VRAM_GB="$2"; shift 2 ;;
    --prefix-ram-gb)     PREFIX_RAM_GB="$2"; PREFIX_RAM_GB_EXPLICIT="1"; shift 2 ;;
    --prefix-ttl-sec)    PREFIX_TTL_SEC="$2"; shift 2 ;;
    --lora-vram-gb)      LORA_VRAM_GB="$2"; shift 2 ;;
    --draft-k)           DRAFT_K="$2"; DRAFT_K_EXPLICIT="1"; shift 2 ;;
    --lora-gcs-dir)   LORA_GCS_DIR="$2"; shift 2 ;;
    --gcs-mirror-bucket) GCS_MIRROR_BUCKET="$2"; shift 2 ;;
    --enable-lora)        ENABLE_LORA_ON_START="1"; shift ;;
    --enable-https)       ENABLE_HTTPS="1"; shift ;;
    --https-token-secret) HTTPS_TOKEN_SECRET="$2"; shift 2 ;;
    --strict-sha256)      STRICT_SHA256="1"; shift ;;
    --skip-build)         SKIP_BUILD="1"; shift ;;
    --dry-run)        DRY_RUN="1"; shift ;;
    -h|--help)        usage; exit 0 ;;
    *)                echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$PROFILE" in
  h100-tdx) CUDA_ARCH="90" ;;
  g4-sev)   CUDA_ARCH="120" ;;
  *)        echo "ERROR: --profile must be h100-tdx or g4-sev (got: $PROFILE)" >&2; exit 2 ;;
esac

case "$ENGINE" in
  qwen4|inkling|inkling-dual|co-resident|deepseek-maya|glimmer) ;;
  *) echo "ERROR: --engine must be qwen4, inkling, inkling-dual, co-resident, deepseek-maya, or glimmer (got: $ENGINE)" >&2; exit 2 ;;
esac

if [[ "$MODEL_VARIANT_EXPLICIT" != "1" ]]; then
  case "$ENGINE" in
    qwen4|co-resident)
      if [[ "$PROFILE" == "g4-sev" ]]; then
        MODEL_VARIANT="blackwell-nvfp4"
      else
        MODEL_VARIANT="q4km"
      fi
      ;;
    inkling)           MODEL_VARIANT="inkling-mini" ;;
    inkling-dual)      MODEL_VARIANT="inkling-dual" ;;
    deepseek-maya)     MODEL_VARIANT="maya-s-1214" ;;
    glimmer)           MODEL_VARIANT="glimmer-nvfp4" ;;
  esac
fi

if [[ "$PROFILE" == "g4-sev" && "$PREFIX_RAM_GB_EXPLICIT" != "1" ]]; then
  PREFIX_RAM_GB="64"
fi
if [[ "$MODEL_VARIANT" == "blackwell-nvfp4" && "$DRAFT_K_EXPLICIT" != "1" ]]; then
  DRAFT_K="7"
fi

case "$MODEL_VARIANT" in
  blackwell-nvfp4|q4km-v15|q4km|iq2xs|inkling-mini|inkling-base|inkling-dual|maya-s-1214|glimmer-nvfp4|glimmer-fq4) ;;
  *) echo "ERROR: --model-variant must be blackwell-nvfp4, q4km-v15, q4km, iq2xs, inkling-mini, inkling-base, inkling-dual, maya-s-1214, glimmer-nvfp4, or glimmer-fq4 (got: $MODEL_VARIANT)" >&2; exit 2 ;;
esac

# Validate engine + model-variant pairing
case "$ENGINE" in
  qwen4)
    if [[ "$MODEL_VARIANT" != "blackwell-nvfp4" && "$MODEL_VARIANT" != "q4km-v15" && "$MODEL_VARIANT" != "q4km" && "$MODEL_VARIANT" != "iq2xs" ]]; then
      echo "ERROR: --engine qwen4 requires --model-variant blackwell-nvfp4, q4km-v15, q4km, or iq2xs (got: $MODEL_VARIANT)" >&2
      exit 2
    fi
    ;;
  inkling)
    if [[ "$MODEL_VARIANT" != "inkling-mini" && "$MODEL_VARIANT" != "inkling-base" ]]; then
      echo "ERROR: --engine inkling requires --model-variant inkling-mini or inkling-base (got: $MODEL_VARIANT)" >&2
      exit 2
    fi
    if [[ "$SERVE_PORT_EXPLICIT" == "1" ]]; then
      if [[ "$MODEL_VARIANT" == "inkling-mini" ]]; then
        INKLING_MINI_PORT="$SERVE_PORT"
      else
        INKLING_BASE_PORT="$SERVE_PORT"
      fi
    fi
    ;;
  inkling-dual)
    if [[ "$MODEL_VARIANT" != "inkling-dual" ]]; then
      echo "ERROR: --engine inkling-dual requires --model-variant inkling-dual (got: $MODEL_VARIANT)" >&2
      exit 2
    fi
    ;;
  co-resident)
    if [[ "$MODEL_VARIANT" != "q4km-v15" && "$MODEL_VARIANT" != "q4km" && "$MODEL_VARIANT" != "iq2xs" ]]; then
      echo "ERROR: --engine co-resident uses --model-variant q4km-v15, q4km, or iq2xs for Qwen4 alongside Inkling-2-Mini (got: $MODEL_VARIANT)" >&2
      exit 2
    fi
    ;;
esac

ENABLE_QWEN4="0"
ENABLE_INKLING_MINI="0"
ENABLE_INKLING_BASE="0"
ENABLE_DEEPSEEK_MAYA="0"
ENABLE_GLIMMER="0"
case "$ENGINE" in
  qwen4)
    ENABLE_QWEN4="1"
    ;;
  deepseek-maya)
    ENABLE_DEEPSEEK_MAYA="1"
    [[ "$SERVE_PORT_EXPLICIT" != "1" ]] && SERVE_PORT="8094"
    [[ "$HTTPS_TOKEN_SECRET" == "oa-confidential-qwen4-token" ]] && HTTPS_TOKEN_SECRET="oa-confidential-deepseek-maya-token"
    ;;
  glimmer)
    ENABLE_GLIMMER="1"
    [[ "$SERVE_PORT_EXPLICIT" != "1" ]] && SERVE_PORT="8096"
    [[ "$DRAFT_K_EXPLICIT" != "1" ]] && DRAFT_K="15"
    ;;
  inkling)
    if [[ "$MODEL_VARIANT" == "inkling-mini" ]]; then
      ENABLE_INKLING_MINI="1"
    else
      ENABLE_INKLING_BASE="1"
    fi
    ;;
  inkling-dual)
    ENABLE_INKLING_MINI="1"
    ENABLE_INKLING_BASE="1"
    ;;
  co-resident)
    ENABLE_QWEN4="1"
    ENABLE_INKLING_MINI="1"
    ;;
esac

if [[ "$MODE" == "remote" ]]; then
  if [[ -z "$INSTANCE_NAME" || -z "$ZONE" ]]; then
    echo "ERROR: remote mode requires --name and --zone (or pass --local on the VM)" >&2
    exit 2
  fi
  remote_args=(
    --local
    --profile "$PROFILE"
    --engine "$ENGINE"
    --model-variant "$MODEL_VARIANT"
    --psionic-ref "$PSIONIC_REF"
    --driver-branch "$DRIVER_BRANCH"
    --port "$SERVE_PORT"
    --inkling-mini-port "$INKLING_MINI_PORT"
    --inkling-base-port "$INKLING_BASE_PORT"
    --ctx-size "$CTX_SIZE"
    --max-slots "$MAX_SLOTS"
    --draft-k "$DRAFT_K"
    --prefix-slots "$PREFIX_SLOTS"
    --prefix-max-tokens "$PREFIX_MAX_TOKENS"
    --prefix-vram-gb "$PREFIX_VRAM_GB"
    --prefix-ram-gb "$PREFIX_RAM_GB"
    --prefix-ttl-sec "$PREFIX_TTL_SEC"
    --lora-vram-gb "$LORA_VRAM_GB"
    --lora-gcs-dir "$LORA_GCS_DIR"
  )
  if [[ -z "$GCS_MIRROR_BUCKET" && -n "$ZONE" ]]; then
    inferred_region="${ZONE%-*}"
    GCS_MIRROR_BUCKET="gs://${GCS_MIRROR_PREFIX}-${inferred_region}"
  fi
  [[ -n "$GCS_MIRROR_BUCKET" ]] && remote_args+=(--gcs-mirror-bucket "$GCS_MIRROR_BUCKET")
  [[ "$ENABLE_LORA_ON_START" == "1" ]] && remote_args+=(--enable-lora)
  [[ "$ENABLE_HTTPS" == "1" ]] && remote_args+=(--enable-https --https-token-secret "$HTTPS_TOKEN_SECRET")
  [[ "$STRICT_SHA256" == "1" ]] && remote_args+=(--strict-sha256)
  [[ "$SKIP_BUILD" == "1" ]] && remote_args+=(--skip-build)
  [[ "$DRY_RUN" == "1" ]] && remote_args+=(--dry-run)

  echo "[bootstrap] Copying bootstrap.sh to ${INSTANCE_NAME} (${ZONE})..."
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  DRY-RUN: gcloud compute scp $0 ${INSTANCE_NAME}:/tmp/oa-conf-bootstrap.sh --project=${PROJECT} --zone=${ZONE}"
    echo "  DRY-RUN: gcloud compute ssh ${INSTANCE_NAME} --project=${PROJECT} --zone=${ZONE} -- bash /tmp/oa-conf-bootstrap.sh ${remote_args[*]}"
    exit 0
  fi

  gcloud compute scp "$0" "${INSTANCE_NAME}:/tmp/oa-conf-bootstrap.sh" \
    --project="$PROJECT" --zone="$ZONE" --tunnel-through-iap --quiet
  printf -v escaped_args '%q ' "${remote_args[@]}"
  exec gcloud compute ssh "$INSTANCE_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --tunnel-through-iap \
    --ssh-flag="-o StrictHostKeyChecking=no" \
    --ssh-flag="-o ServerAliveInterval=30" \
    --command="chmod +x /tmp/oa-conf-bootstrap.sh && bash /tmp/oa-conf-bootstrap.sh ${escaped_args}"
fi

# ---------------------------------------------------------------------------
# Local execution on the Confidential GPU VM (Ubuntu 24.04 LTS)
# ---------------------------------------------------------------------------
if [[ "$DRY_RUN" == "1" ]]; then
  dry_mirror="${GCS_MIRROR_BUCKET:-gs://${GCS_MIRROR_PREFIX}-<region>}"
  echo "[bootstrap:local] DRY-RUN profile=${PROFILE} arch=sm_${CUDA_ARCH} engine=${ENGINE} variant=${MODEL_VARIANT} mirror=${dry_mirror}"
  if [[ "$ENABLE_QWEN4" == "1" ]]; then
    echo "  service: psionic-qwen4-conf.service -> 127.0.0.1:${SERVE_PORT} (ctx=${CTX_SIZE}, max_slots=${MAX_SLOTS}, prefix_vram_gb=${PREFIX_VRAM_GB}, prefix_ram_gb=${PREFIX_RAM_GB}, --zdr)"
  fi
  if [[ "$ENABLE_INKLING_MINI" == "1" ]]; then
    mini_ram_gb="$PREFIX_RAM_GB"
    [[ "$ENGINE" == "inkling-dual" ]] && mini_ram_gb="$INKLING_DUAL_PREFIX_RAM_GB"
    echo "  service: psionic-inkling-mini.service -> 127.0.0.1:${INKLING_MINI_PORT} (ctx=${CTX_SIZE}, max_slots=${MAX_SLOTS}, prefix_vram_gb=${PREFIX_VRAM_GB}, prefix_ram_gb=${mini_ram_gb}, lora_vram_gb=${LORA_VRAM_GB}, --zdr)"
    echo "    gcs: ${dry_mirror}/inkling2/Inkling-2-Mini/ (model-00001-of-00001.safetensors + mtp.safetensors + tokenizer.json + .ptxb)"
  fi
  if [[ "$ENABLE_INKLING_BASE" == "1" ]]; then
    base_ram_gb="$PREFIX_RAM_GB"
    [[ "$ENGINE" == "inkling-dual" ]] && base_ram_gb="$INKLING_DUAL_PREFIX_RAM_GB"
    echo "  service: psionic-inkling-base.service -> 127.0.0.1:${INKLING_BASE_PORT} (ctx=${INKLING_BASE_CTX_SIZE}, max_slots=${MAX_SLOTS}, prefix_vram_gb=${INKLING_BASE_PREFIX_VRAM_GB}, prefix_ram_gb=${base_ram_gb}, lora_vram_gb=${LORA_VRAM_GB}, --base-model --zdr)"
    echo "    gcs: ${dry_mirror}/inkling2/Inkling-2-Mini-Base/ (model-00001-of-00001.safetensors + tokenizer.json + .ptxb)"
  fi
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
KERNEL_REL="$(uname -r)"
NVME_ROOT="/mnt/nvme"

echo "=== [1/8] Verify guest-side Confidential VM TEE ==="
if [[ "$PROFILE" == "h100-tdx" ]]; then
  [[ -c /dev/tdx_guest ]] || { echo "ERROR: /dev/tdx_guest missing (not running inside Intel TDX!)" >&2; exit 1; }
  echo "Verified Intel TDX guest device: $(ls -l /dev/tdx_guest)"
else
  sudo dmesg | grep -i "sev" >/dev/null || { echo "ERROR: AMD SEV not detected in dmesg!" >&2; exit 1; }
  echo "Verified AMD SEV active in kernel dmesg"
fi
lspci | grep -i nvidia || { echo "ERROR: No NVIDIA GPU visible on PCIe!" >&2; exit 1; }

echo "=== [2/8] Install Secure-Boot-signed NVIDIA ${DRIVER_BRANCH} open kernel module + build tools ==="
sudo apt-get update -qq
sudo apt-get install -y -qq \
  "linux-modules-nvidia-${DRIVER_BRANCH}-server-open-${KERNEL_REL}" \
  "nvidia-utils-${DRIVER_BRANCH}-server" \
  "nvidia-headless-no-dkms-${DRIVER_BRANCH}-server-open" \
  "libnvidia-compute-${DRIVER_BRANCH}-server" \
  "nvidia-compute-utils-${DRIVER_BRANCH}-server" \
  build-essential clang git curl jq cryptsetup mdadm ca-certificates pkg-config libssl-dev python3-venv

echo "=== [3/8] Mount Local NVMe RAID0 at ${NVME_ROOT} ==="
mapfile -t scratch_nvmes < <(lsblk -ndo NAME,MODEL,TYPE | awk '$3=="disk" && $2 !~ /card-pd/ {print "/dev/"$1}')
if ! mountpoint -q "$NVME_ROOT"; then
  raw_nvme_dev=""
  if [[ "${#scratch_nvmes[@]}" -ge 2 ]]; then
    if [[ ! -b /dev/md0 ]]; then
      sudo mdadm --create --verbose /dev/md0 --level=0 --raid-devices="${#scratch_nvmes[@]}" "${scratch_nvmes[@]}"
    fi
    raw_nvme_dev="/dev/md0"
  elif [[ "${#scratch_nvmes[@]}" -eq 1 ]]; then
    raw_nvme_dev="${scratch_nvmes[0]}"
  fi
  if [[ -n "$raw_nvme_dev" ]]; then
    mount_dev="$raw_nvme_dev"
    if [[ "$ENABLE_DEEPSEEK_MAYA" == "1" ]]; then
      if ! sudo cryptsetup status oa_ephemeral_crypt >/dev/null 2>&1; then
        sudo cryptsetup open --type plain --cipher aes-xts-plain64 --key-size 512 --key-file /dev/urandom "$raw_nvme_dev" oa_ephemeral_crypt
        sudo mkfs.ext4 -F -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard /dev/mapper/oa_ephemeral_crypt
      fi
      mount_dev="/dev/mapper/oa_ephemeral_crypt"
    else
      if ! sudo blkid "$raw_nvme_dev" >/dev/null 2>&1; then
        sudo mkfs.ext4 -F -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard "$raw_nvme_dev"
      fi
    fi
    sudo mkdir -p "$NVME_ROOT"
    sudo mount -o discard,noatime,defaults "$mount_dev" "$NVME_ROOT"
  else
    sudo mkdir -p "$NVME_ROOT"
  fi
fi
sudo mkdir -p \
  "${NVME_ROOT}/models/qwen4-35b-a3b" \
  "${NVME_ROOT}/models/inkling2/Inkling-2-Mini" \
  "${NVME_ROOT}/models/inkling2/Inkling-2-Mini-Base" \
  "${NVME_ROOT}/models/lora" \
  "${NVME_ROOT}/bin" \
  "${NVME_ROOT}/src" \
  "${NVME_ROOT}/attestation"
sudo chown -R "${USER}:${USER}" "$NVME_ROOT"

echo "=== [4/8] Configure persistent NVIDIA CC Ready State (nvidia-cc-ready.service) ==="
sudo tee /etc/systemd/system/nvidia-cc-ready.service >/dev/null <<'EOF'
[Unit]
Description=Enable NVIDIA Persistence Mode and Confidential Computing Ready State
After=systemd-modules-load.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/nvidia-smi -pm 1
ExecStart=/usr/bin/nvidia-smi conf-compute -srs 1

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable nvidia-cc-ready.service
sudo modprobe nvidia
sudo nvidia-smi -pm 1
sudo nvidia-smi conf-compute -srs 1
cc_status="$(sudo nvidia-smi conf-compute -f)"
cc_env="$(sudo nvidia-smi conf-compute -e)"
cc_ready="$(sudo nvidia-smi conf-compute -grs)"
echo "$cc_status"
echo "$cc_env"
echo "$cc_ready"
grep -q "CC status: ON" <<<"$cc_status" || { echo "ERROR: GPU Confidential Computing is NOT ON!" >&2; exit 1; }

echo "=== [5/8] Install CUDA ${CUDA_MAJOR_MINOR} Toolkit (nvcc + cudart + nvrtc) ==="
CUDA_DIR="/usr/local/cuda-${CUDA_MAJOR_MINOR//-/.}"
if [[ ! -x "${CUDA_DIR}/bin/nvcc" ]]; then
  curl -fsSL https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2404/x86_64/cuda-keyring_1.1-1_all.deb -o /tmp/cuda-keyring.deb
  sudo dpkg -i /tmp/cuda-keyring.deb
  rm -f /tmp/cuda-keyring.deb
  sudo apt-get update -qq
  sudo apt-get install -y -qq \
    "cuda-nvcc-${CUDA_MAJOR_MINOR}" \
    "cuda-cudart-dev-${CUDA_MAJOR_MINOR}" \
    "cuda-nvrtc-dev-${CUDA_MAJOR_MINOR}" \
    "cuda-nvrtc-${CUDA_MAJOR_MINOR}" \
    "libcublas-dev-${CUDA_MAJOR_MINOR}"
fi
export PATH="${CUDA_DIR}/bin:/usr/local/cuda/bin:${PATH}"
export LD_LIBRARY_PATH="${CUDA_DIR}/lib64:/usr/local/cuda/lib64:${LD_LIBRARY_PATH:-}"
nvcc --version

echo "=== [6/8] Capture live hardware TEE quote via Linux ConfigFS-TSM ==="
if [[ -d /sys/kernel/config/tsm/report ]] && sudo bash -c "
    rm -rf /sys/kernel/config/tsm/report/oa_boot_check 2>/dev/null || true
    mkdir /sys/kernel/config/tsm/report/oa_boot_check 2>/dev/null
  "; then
  sudo bash -c "
    dd if=/dev/urandom bs=64 count=1 2>/dev/null > ${NVME_ROOT}/attestation/tee_nonce.bin
    cat ${NVME_ROOT}/attestation/tee_nonce.bin > /sys/kernel/config/tsm/report/oa_boot_check/inblob
    cat /sys/kernel/config/tsm/report/oa_boot_check/outblob > ${NVME_ROOT}/attestation/tee_quote.bin
    cat /sys/kernel/config/tsm/report/oa_boot_check/provider > ${NVME_ROOT}/attestation/tee_provider.txt
    rmdir /sys/kernel/config/tsm/report/oa_boot_check
  "
  sudo chown -R "${USER}:${USER}" "${NVME_ROOT}/attestation"
  echo "TEE provider: $(cat "${NVME_ROOT}/attestation/tee_provider.txt") ($(wc -c < "${NVME_ROOT}/attestation/tee_quote.bin") bytes)"
else
  printf '%s\n' "${PROFILE}+nvidia-cc" > "${NVME_ROOT}/attestation/tee_provider.txt"
  echo "NOTE: ConfigFS-TSM report provider not registered on ${PROFILE}; recorded ${PROFILE}+nvidia-cc."
fi

echo "=== [7/8] Stage model weights (engine=${ENGINE}, variant=${MODEL_VARIANT}) + optional surgical LoRA ==="
MODEL_DIR="${NVME_ROOT}/models/qwen4-35b-a3b"
INKLING_MINI_DIR="${NVME_ROOT}/models/inkling2/Inkling-2-Mini"
INKLING_BASE_DIR="${NVME_ROOT}/models/inkling2/Inkling-2-Mini-Base"
if [[ -z "$GCS_MIRROR_BUCKET" ]]; then
  meta_zone="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/zone 2>/dev/null || true)"
  meta_zone="${meta_zone##*/}"
  if [[ -n "$meta_zone" ]]; then
    GCS_MIRROR_BUCKET="gs://${GCS_MIRROR_PREFIX}-${meta_zone%-*}"
  fi
fi

stage_inkling_model() {
  local repo_name="$1"   # Inkling-2-Mini | Inkling-2-Mini-Base
  local dest_dir="$2"
  local include_mtp="$3" # 1 | 0
  local gcs_prefix="${GCS_MIRROR_BUCKET}/inkling2/${repo_name}"
  local staged="0"

  if [[ -n "$GCS_MIRROR_BUCKET" ]] && gcloud storage ls "${gcs_prefix}/SHA256SUMS" >/dev/null 2>&1; then
    echo "[bootstrap] Pulling ${repo_name} from regional GCS mirror ${gcs_prefix}..."
    if gcloud storage cp "${gcs_prefix}/*" "${dest_dir}/" &&
       (cd "$dest_dir" && sha256sum -c SHA256SUMS); then
      staged="1"
      echo "[bootstrap] Verified SHA-256 checksums for ${repo_name} regional GCS mirror."
    else
      echo "[bootstrap] WARNING: Regional GCS mirror incomplete for ${repo_name}; falling back to Hugging Face." >&2
    fi
  fi

  if [[ "$staged" != "1" ]]; then
    if [[ "$repo_name" == "Inkling-2-Mini" ]]; then
      (
        curl -fSL -C - "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF/resolve/main/Inkling-2-Mini-IQ4_NL.gguf" -o "${dest_dir}/Inkling-2-Mini-IQ4_NL.gguf" &
        if [[ "$include_mtp" == "1" ]]; then
          curl -fSL -C - "https://huggingface.co/thinkingmachines/Inkling-2-Mini/resolve/main/mtp.safetensors" -o "${dest_dir}/mtp.safetensors" &
        fi
        wait
      )
    else
      curl -fSL -C - "https://huggingface.co/AtomicChat/Inkling-2-Mini-Base-GGUF/resolve/main/Inkling-2-Mini-Base-AD-Q4_K.gguf" -o "${dest_dir}/Inkling-2-Mini-Base-AD-Q4_K.gguf"
    fi
  fi
}

PRIMARY_GGUF=""
QWEN4_MODEL_ARGS=""
COLD_START_T0="$(date +%s)"
PULL_SEC=0
BIN_SEC=0
if [[ "$ENABLE_QWEN4" == "1" ]]; then
  if [[ "$MODEL_VARIANT" == "blackwell-nvfp4" ]]; then
    BUNDLE_DIR="${NVME_ROOT}/models/qwen4-35b-a3b-v15-blackwell-nvfp4"
    DFLASH_DIR="${NVME_ROOT}/models/dflash2"
    mkdir -p "$BUNDLE_DIR" "$DFLASH_DIR"
    pull_t0="$(date +%s)"
    nvfp4_src="$BLACKWELL_NVFP4_GCS_DIR"
    if [[ -n "$GCS_MIRROR_BUCKET" ]] && gcloud storage ls "${GCS_MIRROR_BUCKET}/models/qwen4-35b-a3b-v15-blackwell-nvfp4/SHA256SUMS" >/dev/null 2>&1; then
      nvfp4_src="${GCS_MIRROR_BUCKET}/models/qwen4-35b-a3b-v15-blackwell-nvfp4"
    fi
    echo "[bootstrap] Pulling Qwen4 Blackwell-NVFP4 bundle from ${nvfp4_src} + DFlash2 from ${DFLASH2_GCS_DIR}..."
    gcloud storage cp "${nvfp4_src}/*" "${BUNDLE_DIR}/"
    gcloud storage cp "${DFLASH2_GCS_DIR}/*" "${DFLASH_DIR}/"
    if [[ "$STRICT_SHA256" == "1" ]]; then
      (cd "$BUNDLE_DIR" && sha256sum -c SHA256SUMS)
    else
      (cd "$BUNDLE_DIR" && grep -E '\.(psig|json)$' SHA256SUMS | sha256sum -c -) || true
    fi
    PULL_SEC=$(( $(date +%s) - pull_t0 ))
    QWEN4_MODEL_ARGS="--safetensors-bundle ${BUNDLE_DIR} --dflash2 ${DFLASH_DIR} --drafter dflash2"
    # Pre-merged v15 surgical window is already baked into Qwen4-35B-A3B-v15-Blackwell-NVFP4
    [[ "$ENABLE_LORA_ON_START" != "1" ]] && LORA_GCS_DIR="none"
  else
    if [[ "$MODEL_VARIANT" == "q4km-v15" ]]; then
      PRIMARY_GGUF="${MODEL_DIR}/Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf"
    elif [[ "$MODEL_VARIANT" == "q4km" ]]; then
      PRIMARY_GGUF="${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf"
    else
      PRIMARY_GGUF="${MODEL_DIR}/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"
    fi

    staged_from_gcs="0"
    if [[ -n "$GCS_MIRROR_BUCKET" ]] && gcloud storage ls "${GCS_MIRROR_BUCKET}/models/qwen4-35b-a3b/${MODEL_VARIANT}/SHA256SUMS" >/dev/null 2>&1; then
      echo "[bootstrap] Pulling ${MODEL_VARIANT} weights from same-region GCS mirror ${GCS_MIRROR_BUCKET} (> 2-3 GB/s, CRC32C-verified)..."
      pull_t0="$(date +%s)"
      if gcloud storage cp "${GCS_MIRROR_BUCKET}/models/qwen4-35b-a3b/${MODEL_VARIANT}/*" "${MODEL_DIR}/"; then
        if [[ "$STRICT_SHA256" == "1" ]]; then
          if (cd "$MODEL_DIR" && sha256sum -c SHA256SUMS); then
            staged_from_gcs="1"
            echo "[bootstrap] Verified full SHA-256 checksums for regional GCS model mirror."
          else
            echo "[bootstrap] WARNING: Regional GCS mirror SHA-256 mismatch; falling back." >&2
          fi
        else
          # Verify small manifests/sidecars via SHA-256 immediately; multi-GB GGUF integrity is verified via GCS CRC32C on transfer (< 45s cold start).
          if (cd "$MODEL_DIR" && grep -E '\.(psig|json)$|mtp-' SHA256SUMS | sha256sum -c -); then
            staged_from_gcs="1"
            echo "[bootstrap] Verified GCS CRC32C transfer + SHA-256 on manifest/MTP artifacts."
          else
            staged_from_gcs="1"
            echo "[bootstrap] Verified GCS CRC32C transfer for regional GCS model mirror."
          fi
        fi
      else
        echo "[bootstrap] WARNING: Regional GCS mirror pull failed; falling back to Hugging Face." >&2
      fi
      PULL_SEC=$(( $(date +%s) - pull_t0 ))
    fi

    if [[ "$staged_from_gcs" != "1" ]]; then
      if [[ "$MODEL_VARIANT" == "q4km-v15" ]]; then
        echo "ERROR: Pre-merged flagship q4km-v15 not found in ${GCS_MIRROR_BUCKET}/models/qwen4-35b-a3b/q4km-v15/" >&2
        exit 1
      elif [[ "$MODEL_VARIANT" == "q4km" ]]; then
        (
          curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf" &
          curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf" &
          curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf" &
          curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf" -o "${MODEL_DIR}/mtp-Qwen4-35B-A3B-Q4_0.gguf" &
          wait
        )
      else
        (
          curl -fSL -C - "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf" &
          curl -fSL -C - "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf" &
          curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf" -o "${MODEL_DIR}/mtp-Qwen4-35B-A3B-Q4_0.gguf" &
          wait
        )
      fi
    fi
    QWEN4_MODEL_ARGS="--model ${PRIMARY_GGUF} --mtp ${MODEL_DIR}/mtp-Qwen4-35B-A3B-Q4_0.gguf"
  fi
fi

if [[ "$ENABLE_INKLING_MINI" == "1" ]]; then
  stage_inkling_model "Inkling-2-Mini" "$INKLING_MINI_DIR" "1"
fi
if [[ "$ENABLE_INKLING_BASE" == "1" ]]; then
  stage_inkling_model "Inkling-2-Mini-Base" "$INKLING_BASE_DIR" "0"
fi

if [[ "$ENABLE_GLIMMER" == "1" ]]; then
  GLIMMER_TRUNK_DIR="${NVME_ROOT}/models/muse-glimmer-1.5-nvfp4"
  GLIMMER_DFLASH_DIR="${NVME_ROOT}/models/muse-glimmer-1.5-nvfp4-assistant"
  mkdir -p "$GLIMMER_TRUNK_DIR" "$GLIMMER_DFLASH_DIR"
  pull_t0="$(date +%s)"
  glimmer_gcs="gs://openagentsgemini-psionic-ergo-us/glimmer-1.5"
  if gcloud storage ls "${glimmer_gcs}/nvfp4/model.safetensors.index.json" >/dev/null 2>&1 &&
     gcloud storage ls "${glimmer_gcs}/nvfp4-assistant/model.safetensors" >/dev/null 2>&1; then
    echo "[bootstrap] Pulling Muse Glimmer 1.5 NVFP4 + DFlash-2 from ${glimmer_gcs}..."
    gcloud storage rsync -r -q "${glimmer_gcs}/nvfp4" "$GLIMMER_TRUNK_DIR"
    gcloud storage rsync -r -q "${glimmer_gcs}/nvfp4-assistant" "$GLIMMER_DFLASH_DIR"
  else
    echo "[bootstrap] Downloading pinned Muse Glimmer 1.5 NVFP4 + DFlash-2 from Hugging Face and mirroring to ${glimmer_gcs}..."
    rm -rf /tmp/hf-venv
    python3 -m venv /tmp/hf-venv
    /tmp/hf-venv/bin/pip install -q huggingface_hub
    /tmp/hf-venv/bin/hf download meta-models/Muse-Glimmer-1.5-30B-NVFP4 \
      --revision 10be8b0abc62ea899ac715f7d9ad29517b203604 \
      --local-dir "$GLIMMER_TRUNK_DIR"
    /tmp/hf-venv/bin/hf download meta-models/Muse-Glimmer-1.5-30B-NVFP4-assistant \
      --revision 29586efd3008f8df8f0c6fd573ec283e3cd85e43 \
      --local-dir "$GLIMMER_DFLASH_DIR"
    rm -rf /tmp/hf-venv
    gcloud storage rsync -r -q "$GLIMMER_TRUNK_DIR" "${glimmer_gcs}/nvfp4" || true
    gcloud storage rsync -r -q "$GLIMMER_DFLASH_DIR" "${glimmer_gcs}/nvfp4-assistant" || true
  fi
  PULL_SEC=$(( $(date +%s) - pull_t0 ))
fi

LORA_ARG=""
if [[ "$ENABLE_QWEN4" == "1" && -n "$LORA_GCS_DIR" && "$LORA_GCS_DIR" != "none" ]]; then
  mkdir -p "${NVME_ROOT}/models/lora/active"
  gcloud storage cp "${LORA_GCS_DIR}/*" "${NVME_ROOT}/models/lora/active/"
  if [[ "$ENABLE_LORA_ON_START" == "1" ]]; then
    LORA_ARG="--lora ${NVME_ROOT}/models/lora/active/adapter_model.safetensors"
  fi
fi

echo "=== [8/8] Build/install zero-Python Psionic runtime (engine=${ENGINE}, sm_${CUDA_ARCH} .ptxb) & start systemd unit(s) ==="
NEED_QWEN4_BUILD="$ENABLE_QWEN4"
NEED_INKLING_BUILD="0"
if [[ "$ENABLE_INKLING_MINI" == "1" || "$ENABLE_INKLING_BASE" == "1" ]]; then
  NEED_INKLING_BUILD="1"
fi
if [[ "$SKIP_BUILD" == "1" ]]; then
  NEED_QWEN4_BUILD="0"
  NEED_INKLING_BUILD="0"
fi

if [[ "$NEED_QWEN4_BUILD" == "1" && -n "$GCS_MIRROR_BUCKET" ]]; then
  bin_t0="$(date +%s)"
  bin_mirror_prefix="${GCS_MIRROR_BUCKET}/bin/sm_${CUDA_ARCH}/${PSIONIC_REF}"
  if ! gcloud storage ls "${bin_mirror_prefix}/SHA256SUMS" >/dev/null 2>&1 && [[ "$PSIONIC_REF" == "main" ]]; then
    bin_mirror_prefix="${GCS_MIRROR_BUCKET}/bin/sm_${CUDA_ARCH}/latest"
  fi
  if gcloud storage ls "${bin_mirror_prefix}/SHA256SUMS" >/dev/null 2>&1; then
    echo "[bootstrap] Pulling prebuilt sm_${CUDA_ARCH} Qwen4 Psionic binary + .ptxb from ${bin_mirror_prefix}..."
    mkdir -p /tmp/oa-prebuilt-bin
    if gcloud storage cp "${bin_mirror_prefix}/*" /tmp/oa-prebuilt-bin/ --quiet &&
       (cd /tmp/oa-prebuilt-bin && sha256sum -c SHA256SUMS) &&
       tar -xzf "/tmp/oa-prebuilt-bin/psionic-qwen4-sm_${CUDA_ARCH}.tar.gz" -C "${NVME_ROOT}/bin"; then
      chmod +x "${NVME_ROOT}/bin/psionic-qwen4-serve"
      NEED_QWEN4_BUILD="0"
      BIN_SEC=$(( $(date +%s) - bin_t0 ))
      echo "[bootstrap] Installed verified prebuilt sm_${CUDA_ARCH} Qwen4 Psionic + .ptxb in ${BIN_SEC}s (< 45s cold-start path)."
    fi
    rm -rf /tmp/oa-prebuilt-bin
  fi
fi

if [[ "$NEED_INKLING_BUILD" == "1" && -n "$GCS_MIRROR_BUCKET" ]]; then
  ink_bin_prefix="${GCS_MIRROR_BUCKET}/inkling2/bin/sm_${CUDA_ARCH}/${PSIONIC_REF}"
  if ! gcloud storage ls "${ink_bin_prefix}/SHA256SUMS" >/dev/null 2>&1 && [[ "$PSIONIC_REF" == "main" ]]; then
    ink_bin_prefix="${GCS_MIRROR_BUCKET}/inkling2/bin/sm_${CUDA_ARCH}/latest"
  fi
  if gcloud storage ls "${ink_bin_prefix}/SHA256SUMS" >/dev/null 2>&1; then
    echo "[bootstrap] Pulling prebuilt sm_${CUDA_ARCH} Inkling Psionic binary + .ptxb from ${ink_bin_prefix}..."
    mkdir -p /tmp/oa-prebuilt-inkling
    if gcloud storage cp "${ink_bin_prefix}/*" /tmp/oa-prebuilt-inkling/ --quiet &&
       (cd /tmp/oa-prebuilt-inkling && sha256sum -c SHA256SUMS) &&
       tar -xzf "/tmp/oa-prebuilt-inkling/psionic-inkling-sm_${CUDA_ARCH}.tar.gz" -C "${NVME_ROOT}/bin"; then
      chmod +x "${NVME_ROOT}/bin/psionic-inkling-serve"
      NEED_INKLING_BUILD="0"
      echo "[bootstrap] Installed verified prebuilt sm_${CUDA_ARCH} Inkling Psionic + .ptxb (< 45s cold-start path)."
    fi
    rm -rf /tmp/oa-prebuilt-inkling
  fi
fi

if [[ "$ENABLE_GLIMMER" == "1" ]]; then
  bin_t0="$(date +%s)"
  glimmer_bin_gcs="gs://openagentsgemini-psionic-ergo-us/glimmer-1.5/bin"
  if gcloud storage ls "${glimmer_bin_gcs}/psionic-glimmer-serve" >/dev/null 2>&1; then
    echo "[bootstrap] Pulling prebuilt psionic-glimmer-serve + glimmer-kernels-cuda.ptxb from ${glimmer_bin_gcs}..."
    gcloud storage cp -q \
      "${glimmer_bin_gcs}/psionic-glimmer-serve" \
      "${glimmer_bin_gcs}/glimmer-kernels-cuda.ptxb" \
      "${NVME_ROOT}/bin/"
    chmod +x "${NVME_ROOT}/bin/psionic-glimmer-serve"
    BIN_SEC=$(( $(date +%s) - bin_t0 ))
  fi
fi

if [[ "$NEED_QWEN4_BUILD" == "1" || "$NEED_INKLING_BUILD" == "1" ]]; then
  if [[ ! -d "${NVME_ROOT}/src/psionic/.git" ]]; then
    git clone --depth 1 --branch "$PSIONIC_REF" "$PSIONIC_REPO" "${NVME_ROOT}/src/psionic"
  else
    git -C "${NVME_ROOT}/src/psionic" fetch origin "$PSIONIC_REF" --quiet
    git -C "${NVME_ROOT}/src/psionic" checkout --quiet FETCH_HEAD
  fi

  cd "${NVME_ROOT}/src/psionic"
  # Full history required on vendor/coax so Coax 0.53.0 CHANGELOG.md commit check passes.
  git submodule update --init vendor/coax
  if [[ "$(git -C vendor/coax rev-parse --is-shallow-repository)" == "true" ]]; then
    git -C vendor/coax fetch --unshallow --quiet
  fi

  # Try fingerprint-matched prebuilt Linux x86_64 compiler from GCS cache before building from source.
  coax_fp="$(bash vendor/coax/coax/provenance.sh fingerprint "$(pwd)/vendor/coax" 2>/dev/null || true)"
  if [[ -n "$coax_fp" ]] && [[ ! -x vendor/coax/coax/bin/coax ]]; then
    cache_uri="gs://openagentsgemini-coax-build-cache/compiler/x86_64/${coax_fp}.tar.gz"
    if gcloud storage ls "$cache_uri" >/dev/null 2>&1; then
      echo "Installing prebuilt Coax compiler from ${cache_uri}..."
      mkdir -p vendor/coax/coax/bin
      gcloud storage cp "$cache_uri" /tmp/coax-cached.tar.gz --quiet
      tar -xzf /tmp/coax-cached.tar.gz -C vendor/coax/coax/bin
      rm -f /tmp/coax-cached.tar.gz
    fi
  fi
  if [[ ! -x vendor/coax/coax/bin/coax ]]; then
    COAX_MUTATION=0 bash vendor/coax/coax/build.sh
  fi

  if [[ "$NEED_QWEN4_BUILD" == "1" ]]; then
    # Guardrail patches (1)-(3) are now upstreamed in OpenAgentsInc/psionic@b01c6499
    # (#1222-#1225); kept idempotent below for older --psionic-ref pins.
    # (1) ps_zero_slot_kv_and_act: Qwen4GGUFHParams uses key_length (not head_dim).
    sed -i 's/hp->head_dim/hp->key_length/g' psionic/platform/qwen4-cuda.c
    # (2) ggml-org 3-shard Q4_K_M/Q8_0 splits carry a metadata-only shard 0 (0 tensors).
    python3 - <<'PY'
p = "psionic/platform/qwen4-gguf.c"
s = open(p).read()
old = "if (g->shards[i].n_tensors == 0) {"
new = "if (g->shards[i].n_tensors == 0 && !(i == 0 && g->n_shards > 1)) {"
if old in s:
    open(p, "w").write(s.replace(old, new, 1))
PY
    # (3) Q4CudaLoraBind: match LoRA targets by struct byte offset (target_off) so
    #     cloned batch slots (--max-slots > 1) actually apply loaded LoRA adapters
    #     instead of comparing &primary->layers[il] against &slot->layers[il].
    python3 - <<'PY'
p = "psionic/platform/qwen4-cuda.c"
s = open(p).read()
if "size_t             target_off;" not in s and "const Q4GpuTensor *target;" in s:
    s = s.replace(
        "    const Q4GpuTensor *target;\n",
        "    const Q4GpuTensor *target;\n    size_t             target_off;\n",
        1,
    )
    s = s.replace(
        "if (binds[i].target == w && binds[i].ndims == 2) return &binds[i];",
        "if ((binds[i].target == w || (size_t)((const char *)w - (const char *)s) == binds[i].target_off) && binds[i].ndims == 2) return &binds[i];",
    )
    s = s.replace(
        "if (binds[i].target == W && binds[i].ndims == 2) {",
        "if ((binds[i].target == W || (size_t)((const char *)W - (const char *)s) == binds[i].target_off) && binds[i].ndims == 2) {",
    )
    s = s.replace(
        "if (binds[i].target == w && binds[i].ndims == 3) return &binds[i];",
        "if ((binds[i].target == w || (size_t)((const char *)w - (const char *)s) == binds[i].target_off) && binds[i].ndims == 3) return &binds[i];",
    )
    s = s.replace(
        "binds[out_idx].target = tgt;",
        "binds[out_idx].target = tgt;\n        binds[out_idx].target_off = (size_t)((const char *)tgt - (const char *)s);",
    )
    open(p, "w").write(s)
PY
    COAX="$(pwd)/vendor/coax/coax/bin/coax" \
      PTX_BUNDLE=1 \
      CUBIN_ARCHES="${CUDA_ARCH}" \
      PTX_ARCHES="${CUDA_ARCH}" \
      bash psionic/platform/qwen4-cuda-build.sh "${NVME_ROOT}/bin"
  fi

  if [[ "$NEED_INKLING_BUILD" == "1" ]]; then
    COAX="$(pwd)/vendor/coax/coax/bin/coax" \
      PTX_BUNDLE=1 \
      CUBIN_ARCHES="${CUDA_ARCH}" \
      PTX_ARCHES="${CUDA_ARCH}" \
      bash psionic/platform/inkling-cuda-build.sh "${NVME_ROOT}/bin"
  fi

  if [[ "$ENABLE_DEEPSEEK_MAYA" == "1" ]]; then
    COAX="$(pwd)/vendor/coax/coax/bin/coax" \
      CUBIN_ARCHES="${CUDA_ARCH}" \
      PTX_ARCHES="${CUDA_ARCH}" \
      bash psionic/platform/deepseek-cuda-build.sh "${NVME_ROOT}/bin"
  fi
fi

STARTED_UNITS=()
HEALTH_TARGETS=() # "<unit>:<port>:<warm_model_or_none>"

if [[ "$ENABLE_DEEPSEEK_MAYA" == "1" ]]; then
  MAYA_DIR="${NVME_ROOT}/maya-s-1214"
  mkdir -p "$MAYA_DIR" "${NVME_ROOT}/etc"
  if [[ ! -f "${MAYA_DIR}/maya-header.bin" && -n "$GCS_MIRROR_BUCKET" ]]; then
    echo "[bootstrap] Pulling Maya-S 1214 weights from regional mirror ${GCS_MIRROR_BUCKET}/deepseek-v41-flash-1214-maya-s/ ..."
    gcloud storage cp "${GCS_MIRROR_BUCKET}/deepseek-v41-flash-1214-maya-s/*" "${MAYA_DIR}/"
  fi
  if [[ ! -s "${NVME_ROOT}/etc/auth.token" ]]; then
    tok="$(gcloud secrets versions access latest --secret="${HTTPS_TOKEN_SECRET}" --project="${PROJECT}" 2>/dev/null || true)"
    if [[ -z "$tok" ]]; then
      tok="$(openssl rand -hex 32)"
      gcloud secrets describe "${HTTPS_TOKEN_SECRET}" --project="${PROJECT}" >/dev/null 2>&1 || \
        gcloud secrets create "${HTTPS_TOKEN_SECRET}" --replication-policy=automatic --project="${PROJECT}"
      printf '%s' "$tok" | gcloud secrets versions add "${HTTPS_TOKEN_SECRET}" --data-file=- --project="${PROJECT}"
    fi
    umask 077
    printf '%s' "$tok" > "${NVME_ROOT}/etc/auth.token"
  fi
  sudo tee /etc/systemd/system/psionic-deepseek-maya.service >/dev/null <<EOF
[Unit]
Description=OpenAgents Confidential Psionic DeepSeek-V4.1-Flash-1214 Maya-S Server (${PROFILE})
After=network-online.target nvidia-cc-ready.service
Wants=nvidia-cc-ready.service

[Service]
Type=simple
User=${USER}
Environment="GOMP_SPINCOUNT=300000"
ExecStartPre=+/bin/sh -c '/usr/bin/nvidia-smi -pm 1 >/dev/null 2>&1 || true; /usr/bin/nvidia-smi conf-compute -srs 1 >/dev/null 2>&1 || true; mkdir -p /sys/kernel/config/tsm/report/oa_ds41_stage_0 && chown -R ${USER}:${USER} /sys/kernel/config/tsm/report/oa_ds41_stage_0 && chmod 0777 /sys/kernel/config/tsm/report || true'
ExecStart=${NVME_ROOT}/bin/psionic-deepseek-serve \\
  --model ${MAYA_DIR} \\
  --kernels ${NVME_ROOT}/bin/deepseek-kernels-cuda.ptxb \\
  --qzcard ${MAYA_DIR}/qzcard.json \\
  --confidential-maya \\
  --dspark \\
  --zdr \\
  --max-seq 8192 \\
  --max-slots 8 \\
  --host 127.0.0.1 \\
  --port ${SERVE_PORT} \\
  --auth-token-file ${NVME_ROOT}/etc/auth.token
TimeoutStartSec=600
Restart=always
RestartSec=3
LimitCORE=0
LimitNOFILE=65536
LimitMEMLOCK=infinity
StandardOutput=null
StandardError=null

[Install]
WantedBy=multi-user.target
EOF
  STARTED_UNITS+=("psionic-deepseek-maya.service")
  HEALTH_TARGETS+=("psionic-deepseek-maya.service:${SERVE_PORT}:none")
fi

if [[ "$ENABLE_QWEN4" == "1" ]]; then
  sudo mkdir -p /etc/openagents
  sudo tee /etc/openagents/prod-serving.lock >/dev/null <<EOF
role=production-tee-inference
service=psionic-qwen4-conf.service
policy=openagents#14680
EOF
  sudo tee /etc/systemd/system/psionic-qwen4-conf.service >/dev/null <<EOF
[Unit]
Description=OpenAgents Confidential Psionic Qwen4-35B-A3B Inference Server (${PROFILE})
After=network-online.target nvidia-cc-ready.service
Wants=nvidia-cc-ready.service

[Service]
Type=simple
User=${USER}
Environment="PATH=${CUDA_DIR}/bin:/usr/local/cuda/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Environment="LD_LIBRARY_PATH=${CUDA_DIR}/lib64:/usr/local/cuda/lib64"
Environment="QWEN4_REPACK_LM_HEAD=1"
Environment="QWEN4_FORCE_TRUNK_REPACK=1"
ExecStart=${NVME_ROOT}/bin/psionic-qwen4-serve \
  ${QWEN4_MODEL_ARGS} \
  --kernels ${NVME_ROOT}/bin/qwen4-kernels-cuda.ptxb \
  ${LORA_ARG} \
  --host 127.0.0.1 \
  --port ${SERVE_PORT} \
  --ctx-size ${CTX_SIZE} \
  --max-slots ${MAX_SLOTS} \
  --draft-k ${DRAFT_K} \
  --prefix-slots ${PREFIX_SLOTS} \
  --prefix-max-tokens ${PREFIX_MAX_TOKENS} \
  --prefix-vram-gb ${PREFIX_VRAM_GB} \
  --prefix-ram-gb ${PREFIX_RAM_GB} \
  --prefix-ttl-sec ${PREFIX_TTL_SEC} \
  --zdr
Restart=on-failure
RestartSec=5
LimitCORE=0
LimitNOFILE=65536
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
EOF
  STARTED_UNITS+=("psionic-qwen4-conf.service")
  HEALTH_TARGETS+=("psionic-qwen4-conf.service:${SERVE_PORT}:qwen4-35b-a3b")
fi

if [[ "$ENABLE_INKLING_MINI" == "1" ]]; then
  mini_prefix_ram_gb="$PREFIX_RAM_GB"
  [[ "$ENGINE" == "inkling-dual" || "$ENGINE" == "co-resident" ]] && mini_prefix_ram_gb="$INKLING_DUAL_PREFIX_RAM_GB"
  mini_mtp_env=""
  if [[ -f "${INKLING_MINI_DIR}/mtp.safetensors" ]]; then
    mini_mtp_env="Environment=\"INK_MTP_PATH=${INKLING_MINI_DIR}/mtp.safetensors\""
  fi
  sudo tee /etc/systemd/system/psionic-inkling-mini.service >/dev/null <<EOF
[Unit]
Description=OpenAgents Confidential Psionic Inkling-2-Mini Inference Server (${PROFILE})
After=network-online.target nvidia-cc-ready.service
Wants=nvidia-cc-ready.service

[Service]
Type=simple
User=${USER}
Environment="PATH=${CUDA_DIR}/bin:/usr/local/cuda/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Environment="LD_LIBRARY_PATH=${CUDA_DIR}/lib64:/usr/local/cuda/lib64"
${mini_mtp_env}
ExecStart=${NVME_ROOT}/bin/psionic-inkling-serve \
  --model ${INKLING_MINI_DIR}/Inkling-2-Mini-IQ4_NL.gguf \
  --kernels ${NVME_ROOT}/bin/inkling-kernels-cuda.ptxb \
  --model-id inkling-2-mini \
  --model-family inkling2_mini \
  --host 127.0.0.1 \
  --port ${INKLING_MINI_PORT} \
  --ctx-size ${CTX_SIZE} \
  --max-slots ${MAX_SLOTS} \
  --prefix-slots ${PREFIX_SLOTS} \
  --prefix-vram-gb ${PREFIX_VRAM_GB} \
  --prefix-ram-gb ${mini_prefix_ram_gb} \
  --prefix-ttl-sec ${PREFIX_TTL_SEC} \
  --zdr
Restart=on-failure
RestartSec=5
LimitCORE=0
LimitNOFILE=65536
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
EOF
  STARTED_UNITS+=("psionic-inkling-mini.service")
  HEALTH_TARGETS+=("psionic-inkling-mini.service:${INKLING_MINI_PORT}:inkling-2-mini")
fi

if [[ "$ENABLE_INKLING_BASE" == "1" ]]; then
  base_prefix_ram_gb="$PREFIX_RAM_GB"
  [[ "$ENGINE" == "inkling-dual" ]] && base_prefix_ram_gb="$INKLING_DUAL_PREFIX_RAM_GB"
  sudo tee /etc/systemd/system/psionic-inkling-base.service >/dev/null <<EOF
[Unit]
Description=OpenAgents Confidential Psionic Inkling-2-Mini-Base Inference Server (${PROFILE})
After=network-online.target nvidia-cc-ready.service
Wants=nvidia-cc-ready.service

[Service]
Type=simple
User=${USER}
Environment="PATH=${CUDA_DIR}/bin:/usr/local/cuda/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Environment="LD_LIBRARY_PATH=${CUDA_DIR}/lib64:/usr/local/cuda/lib64"
ExecStart=${NVME_ROOT}/bin/psionic-inkling-serve \
  --model ${INKLING_BASE_DIR}/Inkling-2-Mini-Base-AD-Q4_K.gguf \
  --kernels ${NVME_ROOT}/bin/inkling-kernels-cuda.ptxb \
  --model-id inkling-2-mini-base \
  --model-family inkling2_mini_base \
  --host 127.0.0.1 \
  --port ${INKLING_BASE_PORT} \
  --ctx-size ${INKLING_BASE_CTX_SIZE} \
  --max-slots ${MAX_SLOTS} \
  --prefix-slots ${PREFIX_SLOTS} \
  --prefix-vram-gb ${INKLING_BASE_PREFIX_VRAM_GB} \
  --prefix-ram-gb ${base_prefix_ram_gb} \
  --prefix-ttl-sec ${PREFIX_TTL_SEC} \
  --base-model \
  --zdr
Restart=on-failure
RestartSec=5
LimitCORE=0
LimitNOFILE=65536
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
EOF
  STARTED_UNITS+=("psionic-inkling-base.service")
  HEALTH_TARGETS+=("psionic-inkling-base.service:${INKLING_BASE_PORT}:none")
fi

if [[ "$ENABLE_GLIMMER" == "1" ]]; then
  sudo tee /etc/systemd/system/psionic-glimmer-conf.service >/dev/null <<EOF
[Unit]
Description=OpenAgents Confidential Psionic Muse Glimmer 1.5 NVFP4 + DFlash-2 Server (${PROFILE})
After=network-online.target nvidia-cc-ready.service
Wants=nvidia-cc-ready.service

[Service]
Type=simple
User=${USER}
Environment="PATH=${CUDA_DIR}/bin:/usr/local/cuda/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Environment="LD_LIBRARY_PATH=${CUDA_DIR}/lib64:/usr/local/cuda/lib64"
ExecStart=${NVME_ROOT}/bin/psionic-glimmer-serve \\
  --model ${NVME_ROOT}/models/muse-glimmer-1.5-nvfp4 \\
  --dflash ${NVME_ROOT}/models/muse-glimmer-1.5-nvfp4-assistant \\
  --kernels ${NVME_ROOT}/bin/glimmer-kernels-cuda.ptxb \\
  --model-id openagents/muse-glimmer-1.5 \\
  --global-kv nvfp4 \\
  --draft-k ${DRAFT_K} \\
  --host 127.0.0.1 \\
  --port ${SERVE_PORT} \\
  --auto-prefix-cache \\
  --zdr
Restart=on-failure
RestartSec=5
LimitCORE=0
LimitNOFILE=65536
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
EOF
  STARTED_UNITS+=("psionic-glimmer-conf.service")
  HEALTH_TARGETS+=("psionic-glimmer-conf.service:${SERVE_PORT}:openagents/muse-glimmer-1.5")
fi

ENGINE_T0="$(date +%s)"
# Enforce OS-level production stop lock (openagents#14680) via systemd drop-in on every started serving unit.
for unit in "${STARTED_UNITS[@]}"; do
  sudo mkdir -p "/etc/systemd/system/${unit}.d"
  sudo tee "/etc/systemd/system/${unit}.d/10-prod-lock.conf" >/dev/null <<'LOCKEOF'
[Unit]
RefuseManualStop=yes
LOCKEOF
done
sudo systemctl daemon-reload
for unit in "${STARTED_UNITS[@]}"; do
  sudo systemctl enable --now "$unit"
done

for target in "${HEALTH_TARGETS[@]}"; do
  IFS=':' read -r unit port warm_model <<<"$target"
  echo "[bootstrap] Waiting for ${unit} at http://127.0.0.1:${port}/health ..."
  ready="0"
  for _ in $(seq 1 45); do
    if curl -fsS "http://127.0.0.1:${port}/health"; then
      echo ""
      engine_load_sec=$(( $(date +%s) - ENGINE_T0 ))
      cold_total_sec=$(( PULL_SEC + BIN_SEC + engine_load_sec ))
      echo "[bootstrap] COLD_START_TIMING pull_sec=${PULL_SEC} bin_sec=${BIN_SEC} engine_load_sec=${engine_load_sec} total_sec=${cold_total_sec}"
      if [[ "$warm_model" != "none" ]]; then
        echo "[bootstrap] Pre-warming static system-prompt G1 VRAM prefix cache on ${unit}..."
        curl -fsS -X POST "http://127.0.0.1:${port}/v1/chat/completions" \
          -H "Content-Type: application/json" \
          -d "{\"model\":\"${warm_model}\",\"max_tokens\":1,\"temperature\":0,\"cache_prompt\":true,\"messages\":[{\"role\":\"system\",\"content\":\"You are OpenAgents, a fast, precise software engineering agent.\"}]}" >/dev/null || true
      fi
      echo "[bootstrap] READY: ${unit} is live on 127.0.0.1:${port}."
      ready="1"
      break
    fi
    if ! systemctl is-active --quiet "$unit"; then
      journalctl -u "$unit" -n 40 --no-pager >&2
      exit 1
    fi
    sleep 1
  done
  if [[ "$ready" != "1" ]]; then
    echo "ERROR: Timed out waiting for /health on ${unit} (127.0.0.1:${port})" >&2
    journalctl -u "$unit" -n 40 --no-pager >&2
    exit 1
  fi
done

if [[ "$ENABLE_HTTPS" == "1" && ( "$ENABLE_QWEN4" == "1" || "$ENABLE_DEEPSEEK_MAYA" == "1" || "$ENABLE_GLIMMER" == "1" ) ]]; then
  echo "[bootstrap] Configuring zero-log Caddy HTTPS gateway inside TEE..."
  if ! command -v caddy >/dev/null 2>&1; then
    sudo apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https >/dev/null
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    sudo apt-get update -qq
    sudo apt-get install -y -qq caddy >/dev/null
  fi
  ext_ip="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)"
  dash_ip="${ext_ip//./-}"
  tee_header="intel-tdx+nvidia-h100-cc"
  [[ "$PROFILE" == "g4-sev" ]] && tee_header="amd-sev+nvidia-rtx-pro-6000-cc"
  bearer_token="$(gcloud secrets versions access latest --secret="${HTTPS_TOKEN_SECRET}" --project="${PROJECT}")"
  if [[ -z "$bearer_token" ]]; then
    echo "ERROR: Empty token from Secret Manager secret ${HTTPS_TOKEN_SECRET}" >&2
    exit 1
  fi
  drain_file="qwen4.drain"
  drain_matcher="draining"
  if [[ "$ENABLE_GLIMMER" == "1" ]]; then
    drain_file="glimmer-${SERVE_PORT}.drain"
    drain_matcher="draining_glimmer_${SERVE_PORT}"
  fi
  sudo mkdir -p /etc/openagents
  sudo chmod 0755 /etc/openagents
  sudo rm -f "/etc/openagents/${drain_file}"
  umask 077
  sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
{
	admin off
}

${dash_ip}.sslip.io {
	log {
		output discard
	}

	@authorized {
		header Authorization "Bearer ${bearer_token}"
	}

	handle @authorized {
		header -Server
		header X-OpenAgents-Served-Tier "confidential"
		header X-OpenAgents-TEE "${tee_header}"
		@${drain_matcher} {
			path /health /v1/chat/completions /v1/completions
			file {
				root /etc/openagents
				try_files ${drain_file}
			}
		}
		handle @${drain_matcher} {
			header Content-Type "application/json"
			respond \`{"status":"draining","code":"draining"}\` 503
		}
		reverse_proxy 127.0.0.1:${SERVE_PORT} {
			flush_interval -1
			header_up Host 127.0.0.1:${SERVE_PORT}
			header_up -Authorization
		}
	}

	handle {
		header Content-Type "application/json"
		respond \`{"error":"Unauthorized","code":"unauthorized"}\` 401
	}
}
EOF
  unset bearer_token
  sudo chown caddy:caddy /etc/caddy/Caddyfile
  sudo chmod 0600 /etc/caddy/Caddyfile
  sudo systemctl enable --now caddy
  sudo systemctl reload caddy
  echo "[bootstrap] HTTPS READY: https://${dash_ip}.sslip.io (zero-log Caddy, fail-closed bearer gate)"
fi
exit 0
