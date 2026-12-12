#!/usr/bin/env bash
# Stage and synchronize regional GCS artifact mirrors for < 45s Confidential GPU cold starts (IE-14).
#
# Mirrors pinned Qwen4-35B-A3B GGUF shards, MTP weights, surgical LoRAs, and precompiled
# sm_90 / sm_120 psionic-qwen4-serve + qwen4-kernels-cuda.ptxb bundles across regional
# datacenter-adjacent GCS buckets (us-central1, us-south1, us-east5, europe-west4) with
# SHA256SUMS verification so bootstrap.sh pulls at > 2-3 GB/s without Hugging Face egress.
#
# Usage:
#   scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh --dry-run
#   scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh --regions "us-central1 us-south1" --model-variant q4km
#   scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh --stage-local-binaries /mnt/nvme/bin --arch sm_90 --psionic-sha 1762e106
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
BUCKET_PREFIX="${GCS_MIRROR_BUCKET_PREFIX:-openagentsgemini-psionic-mirror}"
REGIONS="us-central1 us-south1 us-east5 europe-west4"
ENGINE="qwen4" # qwen4 | inkling | inkling-dual | co-resident | all
ENGINE_EXPLICIT="0"
MODEL_VARIANT="q4km-v15" # q4km-v15 | q4km | iq2xs | inkling-mini | inkling-base | inkling-dual | all
MODEL_VARIANT_EXPLICIT="0"
SOURCE_LORA_GCS="gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v15_L11_24"
STAGE_MERGED_DIR=""
STAGE_MTP_PATH=""
STAGE_BIN_DIR=""
STAGE_ARCH="sm_90"
PSIONIC_SHA="latest"
WORK_DIR="${TMPDIR:-/tmp}/oa-gcs-mirror-stage"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh [options]

Options:
  --project PROJECT                GCP project ID (default: openagentsgemini)
  --bucket-prefix PREFIX           Regional bucket prefix -> gs://<PREFIX>-<region>
                                   (default: openagentsgemini-psionic-mirror)
  --regions "r1 r2 ..."            Space-separated GCP regions
                                   (default: "us-central1 us-south1 us-east5 europe-west4")
  --engine ENGINE                  qwen4 (default) | inkling | inkling-dual | co-resident | all
  --model-variant VARIANT          q4km-v15 (default) | q4km | iq2xs | inkling-mini | inkling-base | inkling-dual | all
  --source-lora-gcs URI            Source surgical LoRA GCS path (or "none")
  --stage-local-merged-model DIR   Upload local pre-merged Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf + .psig from DIR
  --mtp-path FILE                  Local mtp-Qwen4-35B-A3B-Q4_0.gguf path to bundle with --stage-local-merged-model
  --stage-local-binaries DIR       Upload prebuilt psionic-*-serve + *-kernels-cuda.ptxb from DIR
  --arch ARCH                      CUDA arch tag for staged binary bundle: sm_90 | sm_120 (default: sm_90)
  --psionic-sha SHA                Git commit tag for staged binary bundle (default: latest)
  --work-dir DIR                   Scratch staging dir when pulling initial seed from Hugging Face
  --dry-run                        Print gcloud storage commands without executing network writes
  -h, --help                       Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project)              PROJECT="$2"; shift 2 ;;
    --bucket-prefix)        BUCKET_PREFIX="$2"; shift 2 ;;
    --regions)              REGIONS="$2"; shift 2 ;;
    --engine)               ENGINE="$2"; ENGINE_EXPLICIT="1"; shift 2 ;;
    --model-variant)        MODEL_VARIANT="$2"; MODEL_VARIANT_EXPLICIT="1"; shift 2 ;;
    --source-lora-gcs)            SOURCE_LORA_GCS="$2"; shift 2 ;;
    --stage-local-merged-model)   STAGE_MERGED_DIR="$2"; shift 2 ;;
    --mtp-path)                   STAGE_MTP_PATH="$2"; shift 2 ;;
    --stage-local-binaries)       STAGE_BIN_DIR="$2"; shift 2 ;;
    --arch)                 STAGE_ARCH="$2"; shift 2 ;;
    --psionic-sha)          PSIONIC_SHA="$2"; shift 2 ;;
    --work-dir)             WORK_DIR="$2"; shift 2 ;;
    --dry-run)              DRY_RUN="1"; shift ;;
    -h|--help)              usage; exit 0 ;;
    *)                      echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$ENGINE" in
  qwen4|inkling|inkling-dual|co-resident|all) ;;
  *) echo "ERROR: --engine must be qwen4, inkling, inkling-dual, co-resident, or all (got: $ENGINE)" >&2; exit 2 ;;
esac

if [[ "$ENGINE_EXPLICIT" == "1" && "$MODEL_VARIANT_EXPLICIT" != "1" ]]; then
  case "$ENGINE" in
    qwen4)        MODEL_VARIANT="q4km-v15" ;;
    inkling)      MODEL_VARIANT="inkling-mini" ;;
    inkling-dual) MODEL_VARIANT="inkling-dual" ;;
    co-resident)  MODEL_VARIANT="all" ;;
    all)          MODEL_VARIANT="all" ;;
  esac
fi

case "$MODEL_VARIANT" in
  q4km-v15|q4km|iq2xs|inkling-mini|inkling-base|inkling-dual|all) ;;
  *) echo "ERROR: --model-variant must be q4km-v15, q4km, iq2xs, inkling-mini, inkling-base, inkling-dual, or all (got: $MODEL_VARIANT)" >&2; exit 2 ;;
esac

if [[ "$ENGINE_EXPLICIT" != "1" ]]; then
  case "$MODEL_VARIANT" in
    inkling-mini|inkling-base) ENGINE="inkling" ;;
    inkling-dual)              ENGINE="inkling-dual" ;;
    all)                       ENGINE="all" ;;
  esac
fi

case "$STAGE_ARCH" in
  sm_90|sm_120) ;;
  *) echo "ERROR: --arch must be sm_90 or sm_120 (got: $STAGE_ARCH)" >&2; exit 2 ;;
esac

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi
}

run_cmd() {
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '  DRY-RUN:'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

read -r -a REGION_ARR <<<"$REGIONS"
if [[ "${#REGION_ARR[@]}" -eq 0 ]]; then
  echo "ERROR: --regions must specify at least one GCP region" >&2
  exit 2
fi

SEED_REGION="${REGION_ARR[0]}"
SEED_BUCKET="gs://${BUCKET_PREFIX}-${SEED_REGION}"

echo "[mirror] Ensuring regional buckets exist (uniform bucket-level access, public-access-prevention)..."
for region in "${REGION_ARR[@]}"; do
  bucket="gs://${BUCKET_PREFIX}-${region}"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  DRY-RUN: ensure ${bucket} in ${region} (project=${PROJECT})"
  else
    if ! gcloud storage buckets describe "$bucket" --project="$PROJECT" >/dev/null 2>&1; then
      gcloud storage buckets create "$bucket" \
        --project="$PROJECT" \
        --location="$region" \
        --uniform-bucket-level-access \
        --public-access-prevention
    fi
  fi
done

stage_variant_to_seed() {
  local variant="$1"
  local dest_prefix="${SEED_BUCKET}/models/qwen4-35b-a3b/${variant}"
  local urls=()
  if [[ "$variant" == "q4km" ]]; then
    urls=(
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf"
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf"
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf"
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf"
    )
  else
    urls=(
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf"
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf"
    )
  fi

  echo "[mirror] Checking seed model shards (${variant}) in ${dest_prefix}..."
  if [[ "$DRY_RUN" == "1" ]]; then
    for u in "${urls[@]}"; do
      fname="$(basename "$u")"
      echo "  DRY-RUN: seed ${u} -> ${dest_prefix}/${fname} (+ SHA256SUMS)"
    done
    return 0
  fi

  if gcloud storage ls "${dest_prefix}/SHA256SUMS" >/dev/null 2>&1; then
    echo "[mirror] Seed ${dest_prefix}/SHA256SUMS already present; skipping Hugging Face pull."
    return 0
  fi

  mkdir -p "${WORK_DIR}/${variant}"
  : > "${WORK_DIR}/${variant}/SHA256SUMS"
  for u in "${urls[@]}"; do
    fname="$(basename "$u")"
    curl -fSL -C - "$u" -o "${WORK_DIR}/${variant}/${fname}"
    (cd "${WORK_DIR}/${variant}" && sha256_file "$fname" >> SHA256SUMS)
  done
  gcloud storage cp "${WORK_DIR}/${variant}/"* "${dest_prefix}/"
}

stage_merged_v15_to_seed() {
  local dest_prefix="${SEED_BUCKET}/models/qwen4-35b-a3b/q4km-v15"
  local gguf_name="Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf"
  local psig_name="${gguf_name}.psig"
  local mtp_name="mtp-Qwen4-35B-A3B-Q4_0.gguf"

  echo "[mirror] Checking pre-merged flagship (q4km-v15) in ${dest_prefix}..."
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  DRY-RUN: stage ${STAGE_MERGED_DIR:-<local-merged-dir>}/{${gguf_name},${psig_name},merge_manifest.json} + ${mtp_name} -> ${dest_prefix}/ (+ SHA256SUMS)"
    return 0
  fi

  if [[ -z "$STAGE_MERGED_DIR" ]]; then
    if gcloud storage ls "${dest_prefix}/SHA256SUMS" >/dev/null 2>&1; then
      echo "[mirror] Pre-merged flagship ${dest_prefix}/SHA256SUMS already present."
      return 0
    fi
    echo "ERROR: ${dest_prefix}/SHA256SUMS not found; pass --stage-local-merged-model DIR to upload pre-merged v15 GGUF + .psig." >&2
    exit 1
  fi

  [[ -f "${STAGE_MERGED_DIR}/${gguf_name}" ]] || { echo "ERROR: missing ${STAGE_MERGED_DIR}/${gguf_name}" >&2; exit 1; }
  [[ -f "${STAGE_MERGED_DIR}/${psig_name}" ]] || { echo "ERROR: missing ${STAGE_MERGED_DIR}/${psig_name}" >&2; exit 1; }

  local mtp_src="${STAGE_MTP_PATH}"
  if [[ -z "$mtp_src" ]]; then
    if [[ -f "${STAGE_MERGED_DIR}/${mtp_name}" ]]; then
      mtp_src="${STAGE_MERGED_DIR}/${mtp_name}"
    elif [[ -f "/mnt/nvme/models/qwen4-35b-a3b/${mtp_name}" ]]; then
      mtp_src="/mnt/nvme/models/qwen4-35b-a3b/${mtp_name}"
    fi
  fi
  [[ -n "$mtp_src" && -f "$mtp_src" ]] || { echo "ERROR: missing ${mtp_name}; pass --mtp-path FILE" >&2; exit 1; }

  mkdir -p "${WORK_DIR}/q4km-v15"
  local sums_file="${WORK_DIR}/q4km-v15/SHA256SUMS"
  : > "$sums_file"
  (cd "$STAGE_MERGED_DIR" && sha256_file "$gguf_name" >> "$sums_file" && sha256_file "$psig_name" >> "$sums_file")
  if [[ -f "${STAGE_MERGED_DIR}/merge_manifest.json" ]]; then
    (cd "$STAGE_MERGED_DIR" && sha256_file "merge_manifest.json" >> "$sums_file")
  fi
  (cd "$(dirname "$mtp_src")" && sha256_file "$(basename "$mtp_src")" >> "$sums_file")

  local files_to_upload=(
    "${STAGE_MERGED_DIR}/${gguf_name}"
    "${STAGE_MERGED_DIR}/${psig_name}"
    "$mtp_src"
    "$sums_file"
  )
  if [[ -f "${STAGE_MERGED_DIR}/merge_manifest.json" ]]; then
    files_to_upload+=("${STAGE_MERGED_DIR}/merge_manifest.json")
  fi
  gcloud storage cp "${files_to_upload[@]}" "${dest_prefix}/"
}

stage_inkling_to_seed() {
  local repo_name="$1"   # Inkling-2-Mini | Inkling-2-Mini-Base
  local include_mtp="$2" # 1 | 0
  local dest_prefix="${SEED_BUCKET}/inkling2/${repo_name}"
  local urls=()
  if [[ "$repo_name" == "Inkling-2-Mini" ]]; then
    urls+=("https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF/resolve/main/Inkling-2-Mini-IQ4_NL.gguf")
    if [[ "$include_mtp" == "1" ]]; then
      urls+=("https://huggingface.co/thinkingmachines/Inkling-2-Mini/resolve/main/mtp.safetensors")
    fi
  else
    urls+=("https://huggingface.co/AtomicChat/Inkling-2-Mini-Base-GGUF/resolve/main/Inkling-2-Mini-Base-AD-Q4_K.gguf")
  fi

  echo "[mirror] Checking Inkling seed artifacts (${repo_name}) in ${dest_prefix}..."
  if [[ "$DRY_RUN" == "1" ]]; then
    for u in "${urls[@]}"; do
      fname="$(basename "$u")"
      echo "  DRY-RUN: seed ${u} -> ${dest_prefix}/${fname} (+ SHA256SUMS)"
    done
    return 0
  fi

  if gcloud storage ls "${dest_prefix}/SHA256SUMS" >/dev/null 2>&1; then
    echo "[mirror] Seed ${dest_prefix}/SHA256SUMS already present; skipping Hugging Face pull."
    return 0
  fi

  mkdir -p "${WORK_DIR}/inkling2/${repo_name}"
  : > "${WORK_DIR}/inkling2/${repo_name}/SHA256SUMS"
  for u in "${urls[@]}"; do
    fname="$(basename "$u")"
    curl -fSL -C - "$u" -o "${WORK_DIR}/inkling2/${repo_name}/${fname}"
    (cd "${WORK_DIR}/inkling2/${repo_name}" && sha256_file "$fname" >> SHA256SUMS)
  done
  gcloud storage cp "${WORK_DIR}/inkling2/${repo_name}/"* "${dest_prefix}/"
}

case "$MODEL_VARIANT" in
  all)
    stage_merged_v15_to_seed
    stage_variant_to_seed "q4km"
    stage_variant_to_seed "iq2xs"
    stage_inkling_to_seed "Inkling-2-Mini" "1"
    stage_inkling_to_seed "Inkling-2-Mini-Base" "0"
    ;;
  q4km-v15)
    stage_merged_v15_to_seed
    if [[ "$ENGINE" == "co-resident" ]]; then
      stage_inkling_to_seed "Inkling-2-Mini" "1"
    fi
    ;;
  q4km|iq2xs)
    stage_variant_to_seed "$MODEL_VARIANT"
    if [[ "$ENGINE" == "co-resident" ]]; then
      stage_inkling_to_seed "Inkling-2-Mini" "1"
    fi
    ;;
  inkling-mini)
    stage_inkling_to_seed "Inkling-2-Mini" "1"
    ;;
  inkling-base)
    stage_inkling_to_seed "Inkling-2-Mini-Base" "0"
    ;;
  inkling-dual)
    stage_inkling_to_seed "Inkling-2-Mini" "1"
    stage_inkling_to_seed "Inkling-2-Mini-Base" "0"
    ;;
esac

if [[ -n "$SOURCE_LORA_GCS" && "$SOURCE_LORA_GCS" != "none" ]]; then
  echo "[mirror] Syncing surgical LoRA into ${SEED_BUCKET}/models/lora/active/..."
  run_cmd gcloud storage rsync --recursive "$SOURCE_LORA_GCS" "${SEED_BUCKET}/models/lora/active"
fi

if [[ -n "$STAGE_BIN_DIR" ]]; then
  stage_qwen4_bin="0"
  stage_inkling_bin="0"
  case "$ENGINE" in
    qwen4)               stage_qwen4_bin="1" ;;
    inkling|inkling-dual) stage_inkling_bin="1" ;;
    co-resident|all)     stage_qwen4_bin="1"; stage_inkling_bin="1" ;;
  esac

  if [[ "$stage_qwen4_bin" == "1" ]]; then
    echo "[mirror] Staging prebuilt ${STAGE_ARCH} Qwen4 Psionic runtime + .ptxb bundle (${PSIONIC_SHA})..."
    if [[ "$DRY_RUN" == "1" ]]; then
      echo "  DRY-RUN: tar + sha256 ${STAGE_BIN_DIR}/{psionic-qwen4-serve,qwen4-kernels-cuda.ptxb} -> ${SEED_BUCKET}/bin/${STAGE_ARCH}/${PSIONIC_SHA}/"
    else
      [[ -x "${STAGE_BIN_DIR}/psionic-qwen4-serve" ]] || { echo "ERROR: missing ${STAGE_BIN_DIR}/psionic-qwen4-serve" >&2; exit 1; }
      [[ -f "${STAGE_BIN_DIR}/qwen4-kernels-cuda.ptxb" ]] || { echo "ERROR: missing ${STAGE_BIN_DIR}/qwen4-kernels-cuda.ptxb" >&2; exit 1; }
      mkdir -p "${WORK_DIR}/bin-stage"
      tar -czf "${WORK_DIR}/bin-stage/psionic-qwen4-${STAGE_ARCH}.tar.gz" \
        -C "$STAGE_BIN_DIR" psionic-qwen4-serve qwen4-kernels-cuda.ptxb
      (cd "${WORK_DIR}/bin-stage" && sha256_file "psionic-qwen4-${STAGE_ARCH}.tar.gz" > SHA256SUMS)
      gcloud storage cp "${WORK_DIR}/bin-stage/"* "${SEED_BUCKET}/bin/${STAGE_ARCH}/${PSIONIC_SHA}/"
      if [[ "$PSIONIC_SHA" != "latest" ]]; then
        gcloud storage cp "${WORK_DIR}/bin-stage/"* "${SEED_BUCKET}/bin/${STAGE_ARCH}/latest/"
      fi
    fi
  fi

  if [[ "$stage_inkling_bin" == "1" ]]; then
    echo "[mirror] Staging prebuilt ${STAGE_ARCH} Inkling Psionic runtime + .ptxb bundle (${PSIONIC_SHA})..."
    if [[ "$DRY_RUN" == "1" ]]; then
      echo "  DRY-RUN: tar + sha256 ${STAGE_BIN_DIR}/{psionic-inkling-serve,inkling-kernels-cuda.ptxb} -> ${SEED_BUCKET}/inkling2/bin/${STAGE_ARCH}/${PSIONIC_SHA}/"
    else
      [[ -x "${STAGE_BIN_DIR}/psionic-inkling-serve" ]] || { echo "ERROR: missing ${STAGE_BIN_DIR}/psionic-inkling-serve" >&2; exit 1; }
      [[ -f "${STAGE_BIN_DIR}/inkling-kernels-cuda.ptxb" ]] || { echo "ERROR: missing ${STAGE_BIN_DIR}/inkling-kernels-cuda.ptxb" >&2; exit 1; }
      mkdir -p "${WORK_DIR}/inkling-bin-stage"
      tar -czf "${WORK_DIR}/inkling-bin-stage/psionic-inkling-${STAGE_ARCH}.tar.gz" \
        -C "$STAGE_BIN_DIR" psionic-inkling-serve inkling-kernels-cuda.ptxb
      (cd "${WORK_DIR}/inkling-bin-stage" && sha256_file "psionic-inkling-${STAGE_ARCH}.tar.gz" > SHA256SUMS)
      gcloud storage cp "${WORK_DIR}/inkling-bin-stage/"* "${SEED_BUCKET}/inkling2/bin/${STAGE_ARCH}/${PSIONIC_SHA}/"
      if [[ "$PSIONIC_SHA" != "latest" ]]; then
        gcloud storage cp "${WORK_DIR}/inkling-bin-stage/"* "${SEED_BUCKET}/inkling2/bin/${STAGE_ARCH}/latest/"
      fi
    fi
  fi
fi

if [[ "${#REGION_ARR[@]}" -gt 1 ]]; then
  for region in "${REGION_ARR[@]:1}"; do
    target_bucket="gs://${BUCKET_PREFIX}-${region}"
    echo "[mirror] Replicating ${SEED_BUCKET} -> ${target_bucket} (${region})..."
    run_cmd gcloud storage rsync --recursive "$SEED_BUCKET" "$target_bucket"
  done
fi

echo "[mirror] Regional GCS mirror sync complete across: ${REGIONS}."
