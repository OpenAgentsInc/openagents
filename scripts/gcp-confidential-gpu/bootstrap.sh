#!/usr/bin/env bash
# Idempotent bootstrapper for a Google Cloud Confidential GPU VM running
# zero-Python Psionic (`psionic-qwen4-serve` + CUDA `.ptxb` + `--zdr`).
#
# Supports:
#   --profile h100-tdx : a3-highgpu-1g  (Intel TDX + H100 80GB, sm_90)
#   --profile g4-sev   : g4-standard-48 (AMD SEV   + RTX PRO 6000 96GB, sm_120)
#
# Can be invoked from your Mac/CI (pushes and runs over `gcloud compute ssh`)
# or directly on the VM with `--local`.
#
# Usage:
#   scripts/gcp-confidential-gpu/bootstrap.sh --name oa-conf-h100-us-1 --zone us-central1-a
#   scripts/gcp-confidential-gpu/bootstrap.sh --local --profile h100-tdx --model-variant q4km
set -euo pipefail

MODE="remote"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
INSTANCE_NAME=""
ZONE=""
PROFILE="h100-tdx"
MODEL_VARIANT="q4km" # q4km | iq2xs
PSIONIC_REPO="https://github.com/OpenAgentsInc/psionic.git"
PSIONIC_REF="main"
DRIVER_BRANCH="580"
CUDA_MAJOR_MINOR="12-8"
SERVE_PORT="8093"
CTX_SIZE="1048576"
MAX_SLOTS="32"
DRAFT_K="3"
PREFIX_SLOTS="4"
LORA_GCS_DIR="gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/runs/full40-surgical-v9/v13_native_tight/step_090"
ENABLE_LORA_ON_START="0"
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
  --model-variant VARIANT   q4km (default, ggml-org 3-shard) | iq2xs (unsloth 2-shard)
  --psionic-ref REF         Git branch/tag/commit for OpenAgentsInc/psionic (default: main)
  --driver-branch VER       Ubuntu signed open driver branch (default: 580)
  --port PORT               Loopback listen port (default: 8093, always bound to 127.0.0.1)
  --ctx-size N              Context window (default: 1048576)
  --max-slots N             Active concurrent batch slots 1..32 (default: 32)
  --draft-k N               MTP draft tokens (default: 3)
  --prefix-slots N          Prefix cache slots (default: 4)
  --lora-gcs-dir URI        GCS folder for optional surgical LoRA staging (or "none")
  --enable-lora             Pass --lora to psionic-qwen4-serve on boot (default: stage only)
  --skip-build              Reuse existing /mnt/nvme/bin/psionic-qwen4-serve + .ptxb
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
    --model-variant)  MODEL_VARIANT="$2"; shift 2 ;;
    --psionic-ref)    PSIONIC_REF="$2"; shift 2 ;;
    --driver-branch)  DRIVER_BRANCH="$2"; shift 2 ;;
    --port)           SERVE_PORT="$2"; shift 2 ;;
    --ctx-size)       CTX_SIZE="$2"; shift 2 ;;
    --max-slots)      MAX_SLOTS="$2"; shift 2 ;;
    --prefix-slots)   PREFIX_SLOTS="$2"; shift 2 ;;
    --draft-k)        DRAFT_K="$2"; shift 2 ;;
    --lora-gcs-dir)   LORA_GCS_DIR="$2"; shift 2 ;;
    --enable-lora)    ENABLE_LORA_ON_START="1"; shift ;;
    --skip-build)     SKIP_BUILD="1"; shift ;;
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

case "$MODEL_VARIANT" in
  q4km|iq2xs) ;;
  *)          echo "ERROR: --model-variant must be q4km or iq2xs (got: $MODEL_VARIANT)" >&2; exit 2 ;;
esac

if [[ "$MODE" == "remote" ]]; then
  if [[ -z "$INSTANCE_NAME" || -z "$ZONE" ]]; then
    echo "ERROR: remote mode requires --name and --zone (or pass --local on the VM)" >&2
    exit 2
  fi
  remote_args=(
    --local
    --profile "$PROFILE"
    --model-variant "$MODEL_VARIANT"
    --psionic-ref "$PSIONIC_REF"
    --driver-branch "$DRIVER_BRANCH"
    --port "$SERVE_PORT"
    --ctx-size "$CTX_SIZE"
    --max-slots "$MAX_SLOTS"
    --draft-k "$DRAFT_K"
    --lora-gcs-dir "$LORA_GCS_DIR"
  )
  [[ "$ENABLE_LORA_ON_START" == "1" ]] && remote_args+=(--enable-lora)
  [[ "$SKIP_BUILD" == "1" ]] && remote_args+=(--skip-build)
  [[ "$DRY_RUN" == "1" ]] && remote_args+=(--dry-run)

  echo "[bootstrap] Copying bootstrap.sh to ${INSTANCE_NAME} (${ZONE})..."
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  DRY-RUN: gcloud compute scp $0 ${INSTANCE_NAME}:/tmp/oa-conf-bootstrap.sh --project=${PROJECT} --zone=${ZONE}"
    echo "  DRY-RUN: gcloud compute ssh ${INSTANCE_NAME} --project=${PROJECT} --zone=${ZONE} -- bash /tmp/oa-conf-bootstrap.sh ${remote_args[*]}"
    exit 0
  fi

  gcloud compute scp "$0" "${INSTANCE_NAME}:/tmp/oa-conf-bootstrap.sh" \
    --project="$PROJECT" --zone="$ZONE" --quiet
  printf -v escaped_args '%q ' "${remote_args[@]}"
  exec gcloud compute ssh "$INSTANCE_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --ssh-flag="-o StrictHostKeyChecking=no" \
    --ssh-flag="-o ServerAliveInterval=30" \
    --command="chmod +x /tmp/oa-conf-bootstrap.sh && bash /tmp/oa-conf-bootstrap.sh ${escaped_args}"
fi

# ---------------------------------------------------------------------------
# Local execution on the Confidential GPU VM (Ubuntu 24.04 LTS)
# ---------------------------------------------------------------------------
if [[ "$DRY_RUN" == "1" ]]; then
  echo "[bootstrap:local] DRY-RUN profile=${PROFILE} arch=sm_${CUDA_ARCH} variant=${MODEL_VARIANT} port=127.0.0.1:${SERVE_PORT}"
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
  sudo dmesg | grep -qi "sev" || { echo "ERROR: AMD SEV not detected in dmesg!" >&2; exit 1; }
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
  build-essential clang git curl jq mdadm ca-certificates pkg-config libssl-dev python3-venv

echo "=== [3/8] Mount Local NVMe RAID0 at ${NVME_ROOT} ==="
mapfile -t scratch_nvmes < <(lsblk -ndo NAME,MODEL,TYPE | awk '$3=="disk" && $2 !~ /card-pd/ {print "/dev/"$1}')
if ! mountpoint -q "$NVME_ROOT"; then
  if [[ "${#scratch_nvmes[@]}" -ge 2 ]]; then
    if [[ ! -b /dev/md0 ]]; then
      sudo mdadm --create --verbose /dev/md0 --level=0 --raid-devices="${#scratch_nvmes[@]}" "${scratch_nvmes[@]}"
      sudo mkfs.ext4 -F -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard /dev/md0
    fi
    sudo mkdir -p "$NVME_ROOT"
    sudo mount -o discard,defaults /dev/md0 "$NVME_ROOT"
  elif [[ "${#scratch_nvmes[@]}" -eq 1 ]]; then
    sudo mkfs.ext4 -F -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard "${scratch_nvmes[0]}"
    sudo mkdir -p "$NVME_ROOT"
    sudo mount -o discard,defaults "${scratch_nvmes[0]}" "$NVME_ROOT"
  else
    sudo mkdir -p "$NVME_ROOT"
  fi
fi
sudo mkdir -p "${NVME_ROOT}/models/qwen4-35b-a3b" "${NVME_ROOT}/models/lora" "${NVME_ROOT}/bin" "${NVME_ROOT}/src" "${NVME_ROOT}/attestation"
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
if [[ -d /sys/kernel/config/tsm/report ]]; then
  sudo bash -c "
    rm -rf /sys/kernel/config/tsm/report/oa_boot_check 2>/dev/null || true
    mkdir -p /sys/kernel/config/tsm/report/oa_boot_check
    dd if=/dev/urandom bs=64 count=1 2>/dev/null > ${NVME_ROOT}/attestation/tee_nonce.bin
    cat ${NVME_ROOT}/attestation/tee_nonce.bin > /sys/kernel/config/tsm/report/oa_boot_check/inblob
    cat /sys/kernel/config/tsm/report/oa_boot_check/outblob > ${NVME_ROOT}/attestation/tee_quote.bin
    cat /sys/kernel/config/tsm/report/oa_boot_check/provider > ${NVME_ROOT}/attestation/tee_provider.txt
    rmdir /sys/kernel/config/tsm/report/oa_boot_check
  "
  sudo chown -R "${USER}:${USER}" "${NVME_ROOT}/attestation"
  echo "TEE provider: $(cat "${NVME_ROOT}/attestation/tee_provider.txt") ($(wc -c < "${NVME_ROOT}/attestation/tee_quote.bin") bytes)"
else
  echo "NOTE: /sys/kernel/config/tsm/report not available on this kernel/platform."
fi

echo "=== [7/8] Stage Qwen4-35B-A3B (${MODEL_VARIANT}) + MTP + optional surgical LoRA ==="
MODEL_DIR="${NVME_ROOT}/models/qwen4-35b-a3b"
if [[ "$MODEL_VARIANT" == "q4km" ]]; then
  PRIMARY_GGUF="${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf"
  (
    curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf" &
    curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf" &
    curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf" &
    curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf" -o "${MODEL_DIR}/mtp-Qwen4-35B-A3B-Q4_0.gguf" &
    wait
  )
else
  PRIMARY_GGUF="${MODEL_DIR}/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"
  (
    curl -fSL -C - "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf" &
    curl -fSL -C - "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf" -o "${MODEL_DIR}/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf" &
    curl -fSL -C - "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf" -o "${MODEL_DIR}/mtp-Qwen4-35B-A3B-Q4_0.gguf" &
    wait
  )
fi

LORA_ARG=""
if [[ -n "$LORA_GCS_DIR" && "$LORA_GCS_DIR" != "none" ]]; then
  mkdir -p "${NVME_ROOT}/models/lora/active"
  gcloud storage cp "${LORA_GCS_DIR}/*" "${NVME_ROOT}/models/lora/active/"
  if [[ "$ENABLE_LORA_ON_START" == "1" ]]; then
    LORA_ARG="--lora ${NVME_ROOT}/models/lora/active/adapter_model.safetensors"
  fi
fi

echo "=== [8/8] Build zero-Python psionic-qwen4-serve (sm_${CUDA_ARCH} .ptxb) & start systemd unit ==="
if [[ "$SKIP_BUILD" != "1" ]]; then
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
    if gcloud storage stat "$cache_uri" >/dev/null 2>&1; then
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
  # (4) Batched multi-turn prefix cache restoration + H100 1M prefill batching:
  #     - Query & advance queued unfilled prompts to longest saved turn-boundary snapshot
  #       before ps_batch_step (fixing 0% cache hit on prompts > prefill_chunk).
  #     - Save snapshots before the trailing <|im_start|>assistant\n<think>... generation suffix
  #       and set cache_policy AFTER qwen4_session_fork_state so tenant salt_id is preserved.
  #     - Pass req_n = min(pos + 1, prompt_len) to qwen4_prefix_restore so usable_len succeeds
  #       for snapshots saved without logits.
  #     - Unlock max_batch=1024 on >=40 GiB VRAM GPUs at >64K ctx and prefill_chunk=512.
  python3 - <<'PY'
p = "psionic/platform/batch-scheduler.h"
s = open(p).read()
if "ps_batch_list_unfilled_queued" not in s:
    decl = """
typedef struct {
    int64_t        req_id;
    const int32_t *prompt_ptr;
    int            prompt_len;
    uint64_t       salt_id;
    void          *user_ctx;
} PsBatchUnfilledItem;

int ps_batch_list_unfilled_queued(PsBatchScheduler *sched, PsBatchUnfilledItem *out, int cap);
"""
    t = "int ps_batch_advance_prefix(PsBatchScheduler *sched, int64_t req_id, int shared_len);"
    if t in s:
        open(p, "w").write(s.replace(t, t + "\n" + decl, 1))

p = "psionic/platform/batch-scheduler.c"
s = open(p).read()
if "ps_batch_list_unfilled_queued" not in s:
    impl = """
int ps_batch_list_unfilled_queued(PsBatchScheduler *s, PsBatchUnfilledItem *out, int cap) {
    if (!s || !out || cap <= 0) return 0;
    bs_lock(s);
    int n = 0;
    if (!s->shutdown_flag) {
        for (int p = 0; p < PS_BATCH_MAX_POOL && n < cap; p++) {
            PsBatchTicket *t = s->by_pool[p];
            if (!t) continue;
            if (s->cb.phase.e[p] == COAX_CbSlotPhase_queued && s->cb.filled.e[p] == 0 && t->prompt_len > 64) {
                out[n].req_id = t->req_id;
                out[n].prompt_ptr = t->hist_tokens;
                out[n].prompt_len = t->prompt_len;
                out[n].salt_id = t->salt_id;
                out[n].user_ctx = t->user_ctx;
                n++;
            }
        }
    }
    bs_unlock(s);
    return n;
}
"""
    t = "int ps_batch_advance_prefix(PsBatchScheduler *s, int64_t req_id, int shared_len) {"
    if t in s:
        open(p, "w").write(s.replace(t, impl + "\n" + t, 1))

p = "psionic/platform/qwen4-cuda.c"
s = open(p).read()
if "qwen4_prefix_query_match(" not in s:
    qfn = """int qwen4_prefix_query_match(Qwen4Session *s, const int32_t *tokens, int n_tokens) {
    if (!s || !tokens || n_tokens <= 0) return 0;
    (void)qwen4_prefix_sweep_expired(s, s->cur_now_ms);
    const int n_slots = qwen4_prefix_slot_count(s);
    coax_t_Q4PrefixSlot slots[Q4_MAX_SNAPS];
    q4_build_prefix_slot_views(s, tokens, n_tokens, slots);
    const coax_rv_t_Q4PrefixSlot slots_rv = { slots, (int64_t)n_slots };
    coax_t_Q4PrefixRestorePlan plan = q4_prefix_plan_restore_salted(
        slots_rv, (int64_t)n_slots, (int64_t)n_tokens, 1,
        s->cur_salt_id, s->cur_now_ms);
    if (!plan.hit || plan.slot < 0 || plan.slot >= n_slots) return 0;
    const Q4PrefixSnap *sn = &s->snaps[(int)plan.slot];
    if (plan.need_kv_upload && (!sn->has_kv_backup || sn->kv_mode != s->kv_mode)) return 0;
    return sn->pos;
}

"""
    t = "int qwen4_prefix_restore(Qwen4Session *s, const int32_t *tokens, int n_tokens) {"
    if t in s:
        s = s.replace(t, qfn + t, 1)
old_mb = "    s->max_batch = 256;\n    if (s->max_ctx <= 65536) {"
if old_mb in s:
    s = s.replace(old_mb, "    s->max_batch = 256;\n    if (s->max_ctx <= 65536 || free_vram >= 40ULL * 1024ULL * 1024ULL * 1024ULL) {", 1)
    s = s.replace("        int start_ci = found_sw ? 1 : 0;", "        int start_ci = (found_sw || s->max_ctx > 65536) ? 1 : 0;", 1)
    s = s.replace("            size_t scr_b = cand_scr_mb[ci] << 20;", "            size_t qsa_extra = (s->max_ctx > 65536) ? ((size_t)cand_batches[ci] * (size_t)(((s->max_ctx + Q4_MAX_BATCH) / 4) + 16) * 4ULL) : 0ULL;\n            size_t scr_b = (cand_scr_mb[ci] << 20) + qsa_extra;", 1)
open(p, "w").write(s)

p = "psionic/platform/qwen4-serve.c"
s = open(p).read()
if "qwen4_prefix_query_match" not in s:
    s = s.replace(
        "Q4_WEAK_HOOK int qwen4_prefix_sweep_expired(Qwen4Session *s, int64_t now_ms) {",
        "Q4_WEAK_HOOK int qwen4_prefix_query_match(Qwen4Session *s, const int32_t *tokens, int n_tokens) { (void)s; (void)tokens; (void)n_tokens; return 0; }\n\nQ4_WEAK_HOOK int qwen4_prefix_sweep_expired(Qwen4Session *s, int64_t now_ms) {",
        1,
    )
    s = s.replace(
        "    return end_sys;\n}",
        "    return end_sys;\n}\n\nstatic int find_cacheable_turn_prefix_len(const int32_t *ids, int n_ids) {\n    if (!ids || n_ids < 64) return 0;\n    int lo = n_ids - 16; if (lo < 64) lo = 64;\n    for (int i = n_ids - 1; i >= lo; i--) {\n        if (ids[i] == QWEN4_TOK_IM_END) {\n            int end = i + 1;\n            if (end < n_ids && ids[end] == 198) end++;\n            return (end < n_ids) ? end : 0;\n        }\n    }\n    return 0;\n}",
        1,
    )
    s = s.replace(
        "    PsBatchForkPlan fplan;",
        """    {
        PsBatchUnfilledItem uf[PS_BATCH_MAX_POOL];
        int n_uf = ps_batch_list_unfilled_queued(sv->batch_sched, uf, PS_BATCH_MAX_POOL);
        for (int u = 0; u < n_uf; u++) {
            uintptr_t uflags = (uintptr_t)uf[u].user_ctx;
            if (!(uflags & 1u) || uf[u].prompt_len <= 64 || !uf[u].prompt_ptr) continue;
            qwen4_session_set_cache_policy(sv->sess, uf[u].salt_id, wall_epoch_ms(), ttl_ms, sv->zdr_mode);
            int matched = qwen4_prefix_query_match(sv->sess, uf[u].prompt_ptr, uf[u].prompt_len - 1);
            if (matched >= 64 && matched < uf[u].prompt_len) {
                (void)ps_batch_advance_prefix(sv->batch_sched, uf[u].req_id, matched);
            }
        }
    }

    PsBatchForkPlan fplan;""",
        1,
    )
    s = s.replace(
        "int base = qwen4_prefix_restore(sv->sess, it->pos > 0 ? it->prompt_ptr : NULL, it->pos);",
        "int req_n = (it->pos < it->prompt_len) ? (it->pos + 1) : it->pos;\n                int base = qwen4_prefix_restore(sv->sess, it->pos > 0 ? it->prompt_ptr : NULL, req_n);",
        1,
    )
    s = s.replace(
        """        int cur_pos = qwen4_session_pos(ss);
        int end_pos = it->pos + it->count;
        int prc = (cur_pos < end_pos)
            ? qwen4_prefill(ss, it->prompt_ptr + cur_pos, end_pos - cur_pos, it->emit ? 1 : 0) : 0;
        if (prc != 0) {
            qwen4_session_reset(ss);
            sv->slot_req_ids[sl] = 0;
            ps_batch_fail_request(sv->batch_sched, it->req_id);
            continue;
        }
        if (it->emit) {
            int32_t tok_id = q4_batch_sample_filtered(sv->batch_sched, it->req_id, ss, suppress_tc);
            if (cache_prompt && it->prompt_len >= 64 && sv->prefix_slots > 0) {
                qwen4_session_set_cache_policy(sv->sess, it->salt_id, wall_epoch_ms(), ttl_ms, sv->zdr_mode);
                if (qwen4_session_fork_state(sv->sess, ss) == 0) {
                    qwen4_prefix_save(sv->sess, it->prompt_ptr, it->prompt_len);
                }
            }""",
        """        int cur_pos = qwen4_session_pos(ss);
        int end_pos = it->pos + it->count;
        int prc = 0;
        int saved_turn_snap = 0;
        if (cur_pos < end_pos) {
            int turn_len = (cache_prompt && sv->prefix_slots > 0)
                ? find_cacheable_turn_prefix_len(it->prompt_ptr, it->prompt_len) : 0;
            if (turn_len >= 64 && cur_pos < turn_len && end_pos >= turn_len) {
                prc = qwen4_prefill(ss, it->prompt_ptr + cur_pos, turn_len - cur_pos, 0);
                if (prc == 0) {
                    if (qwen4_session_fork_state(sv->sess, ss) == 0) {
                        qwen4_session_set_cache_policy(sv->sess, it->salt_id, wall_epoch_ms(), ttl_ms, sv->zdr_mode);
                        qwen4_prefix_save(sv->sess, it->prompt_ptr, turn_len);
                        saved_turn_snap = 1;
                    }
                    if (end_pos > turn_len) {
                        prc = qwen4_prefill(ss, it->prompt_ptr + turn_len, end_pos - turn_len, it->emit ? 1 : 0);
                    }
                }
            } else {
                prc = qwen4_prefill(ss, it->prompt_ptr + cur_pos, end_pos - cur_pos, it->emit ? 1 : 0);
            }
        }
        if (prc != 0) {
            qwen4_session_reset(ss);
            sv->slot_req_ids[sl] = 0;
            ps_batch_fail_request(sv->batch_sched, it->req_id);
            continue;
        }
        if (it->emit) {
            int32_t tok_id = q4_batch_sample_filtered(sv->batch_sched, it->req_id, ss, suppress_tc);
            if (!saved_turn_snap && cache_prompt && it->prompt_len >= 64 && sv->prefix_slots > 0) {
                if (qwen4_session_fork_state(sv->sess, ss) == 0) {
                    qwen4_session_set_cache_policy(sv->sess, it->salt_id, wall_epoch_ms(), ttl_ms, sv->zdr_mode);
                    qwen4_prefix_save(sv->sess, it->prompt_ptr, it->prompt_len);
                }
            }""",
        1,
    )
    s = s.replace(
        "    bcfg.max_step_tokens = (opened >= 16) ? 1024 : 512;\n    bcfg.prefill_chunk = (opened >= 4) ? 256 : 512;",
        "    bcfg.max_step_tokens = 1024;\n    bcfg.prefill_chunk = 512;",
        1,
    )
    open(p, "w").write(s)
PY

  COAX="$(pwd)/vendor/coax/coax/bin/coax" \
    PTX_BUNDLE=1 \
    CUBIN_ARCHES="${CUDA_ARCH}" \
    PTX_ARCHES="${CUDA_ARCH}" \
    bash psionic/platform/qwen4-cuda-build.sh "${NVME_ROOT}/bin"
fi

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
  --model ${PRIMARY_GGUF} \
  --kernels ${NVME_ROOT}/bin/qwen4-kernels-cuda.ptxb \
  --mtp ${MODEL_DIR}/mtp-Qwen4-35B-A3B-Q4_0.gguf \
  ${LORA_ARG} \
  --host 127.0.0.1 \
  --port ${SERVE_PORT} \
  --ctx-size ${CTX_SIZE} \
  --max-slots ${MAX_SLOTS} \
  --draft-k ${DRAFT_K} \
  --prefix-slots ${PREFIX_SLOTS} \
  --zdr
Restart=on-failure
RestartSec=5
LimitCORE=0
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now psionic-qwen4-conf.service

echo "[bootstrap] Waiting for http://127.0.0.1:${SERVE_PORT}/health ..."
for _ in $(seq 1 45); do
  if curl -fsS "http://127.0.0.1:${SERVE_PORT}/health"; then
    echo ""
    echo "[bootstrap] READY: Confidential Psionic endpoint is live on 127.0.0.1:${SERVE_PORT}."
    exit 0
  fi
  if ! systemctl is-active --quiet psionic-qwen4-conf.service; then
    journalctl -u psionic-qwen4-conf.service -n 40 --no-pager >&2
    exit 1
  fi
  sleep 2
done

echo "ERROR: Timed out waiting for /health on 127.0.0.1:${SERVE_PORT}" >&2
journalctl -u psionic-qwen4-conf.service -n 40 --no-pager >&2
exit 1
