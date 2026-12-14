#!/usr/bin/env bash
# Stream-mirror pinned `deepseek-ai/DeepSeek-V4.1-Flash-1214` (MIT, 48 shards, 510.31 GB)
# from HuggingFace directly to GCS (zero local disk usage; idempotent skip of existing objects).
# Files > 16 GiB (such as the two 94.5 GiB Host-RAM Engram shards 47 & 48) are streamed via
# 16-way parallel HTTP Range chunks and atomically joined with `gcloud storage objects compose`.
#
# Run on a GCP VM / Cloud TPU worker for multi-GB/s GCP-internal GCS ingress:
#   scripts/gcp-tpu-deepseek/seed-gcs.sh --dest gs://openagentsgemini-psionic-mirror-us-east5/deepseek-v41-flash-1214
set -euo pipefail

export SSH_CONNECTION=1

REPO="deepseek-ai/DeepSeek-V4.1-Flash-1214"
REV="8108c1f477ea07125394e8be834696f6f9b13cfe"
DEST="gs://openagentsgemini-psionic-mirror-us-east5/deepseek-v41-flash-1214"
CONCURRENCY="12"
RANGE_PARTS="16"
DRY_RUN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dest)        DEST="${2%/}"; shift 2 ;;
    --rev)         REV="$2"; shift 2 ;;
    --concurrency) CONCURRENCY="$2"; shift 2 ;;
    --range-parts) RANGE_PARTS="$2"; shift 2 ;;
    --dry-run)     DRY_RUN="1"; shift ;;
    -h|--help)
      echo "Usage: $0 [--dest gs://bucket/prefix] [--rev SHA] [--concurrency N] [--range-parts N] [--dry-run]"
      exit 0
      ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

FILES=(
  config.json
  tokenizer.json
  tokenizer_config.json
  chat_template.jinja
  model.safetensors.index.json
)
for i in $(seq -w 1 48); do
  FILES+=("model-000${i}-of-00048.safetensors")
done

echo "[seed-gcs] Mirroring ${REPO}@${REV} (${#FILES[@]} files) -> ${DEST} (concurrency=${CONCURRENCY}, range_parts=${RANGE_PARTS})"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "  [DRY-RUN] first=${FILES[0]} last=${FILES[${#FILES[@]}-1]}"
  exit 0
fi

EXISTING="$(timeout 30 gcloud storage ls "${DEST}/" 2>/dev/null || true)"
SMALL_MISSING=()
LARGE_MISSING=()
for f in "${FILES[@]}"; do
  if grep -Fq "${DEST}/${f}" <<< "$EXISTING"; then
    continue
  fi
  if [[ "$f" == "model-00047-of-00048.safetensors" || "$f" == "model-00048-of-00048.safetensors" ]]; then
    LARGE_MISSING+=("$f")
  else
    SMALL_MISSING+=("$f")
  fi
done

echo "[seed-gcs] Already present: $(( ${#FILES[@]} - ${#SMALL_MISSING[@]} - ${#LARGE_MISSING[@]} )), small missing: ${#SMALL_MISSING[@]}, large Engram missing: ${#LARGE_MISSING[@]}"

export REPO REV DEST
if [[ ${#SMALL_MISSING[@]} -gt 0 ]]; then
  printf '%s\n' "${SMALL_MISSING[@]}" | xargs -P "$CONCURRENCY" -I{} bash -c '
    f="$1"
    url="https://huggingface.co/${REPO}/resolve/${REV}/${f}"
    echo "[seed-gcs] streaming ${f}..."
    if curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 20 "$url" | gcloud storage cp - "${DEST}/${f}" --quiet; then
      echo "[seed-gcs] OK ${f}"
    else
      echo "[seed-gcs] FAIL ${f}" >&2
      exit 1
    fi
  ' _ {}
fi

stream_large_composed() {
  local f="$1"
  local url="https://huggingface.co/${REPO}/resolve/${REV}/${f}"
  local total_bytes
  total_bytes="$(curl -fsSLI "$url" | tr -d '\r' | awk 'tolower($1)=="content-length:" {len=$2} END {print len}')"
  if [[ -z "$total_bytes" || "$total_bytes" -le 0 ]]; then
    echo "[seed-gcs] ERROR: could not determine Content-Length for ${f}" >&2
    return 1
  fi
  echo "[seed-gcs] Range-streaming ${f} (${total_bytes} bytes in ${RANGE_PARTS} parallel parts)..."
  local chunk=$(( (total_bytes + RANGE_PARTS - 1) / RANGE_PARTS ))
  local tmp_prefix="${DEST}/._tmp_${f}"
  local specs=()
  local parts=()
  for (( p=0; p<RANGE_PARTS; p++ )); do
    local s=$(( p * chunk ))
    local e=$(( s + chunk - 1 ))
    if [[ $e -ge $total_bytes ]]; then
      e=$(( total_bytes - 1 ))
    fi
    if [[ $s -gt $e ]]; then
      break
    fi
    local pidx
    pidx="$(printf '%02d' "$p")"
    local part_uri="${tmp_prefix}.part${pidx}"
    parts+=("$part_uri")
    specs+=("${s}|${e}|${part_uri}")
  done

  export url
  printf '%s\n' "${specs[@]}" | xargs -P "$RANGE_PARTS" -I{} bash -c '
    set -euo pipefail
    IFS="|" read -r s e uri <<< "$1"
    want=$(( e - s + 1 ))
    for attempt in 1 2 3; do
      if curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 20 -r "${s}-${e}" "$url" \
        | gcloud storage cp - "$uri" --quiet; then
        got="$(gcloud storage ls -l "$uri" | awk "NR==1 {print \$1}")"
        if [[ "$got" == "$want" ]]; then
          exit 0
        fi
        echo "[seed-gcs] WARN short part ${uri} (attempt ${attempt}: got=${got} want=${want}); retrying..." >&2
      fi
      sleep 2
    done
    echo "[seed-gcs] ERROR part ${uri} failed after 3 attempts" >&2
    exit 1
  ' _ {}

  echo "[seed-gcs] Composing ${#parts[@]} parts -> ${DEST}/${f}..."
  gcloud storage objects compose "${parts[@]}" "${DEST}/${f}" --quiet
  gcloud storage rm "${parts[@]}" --quiet >/dev/null 2>&1 || true

  local got_bytes
  got_bytes="$(gcloud storage ls -l "${DEST}/${f}" | awk 'NR==1 {print $1}')"
  if [[ "$got_bytes" != "$total_bytes" ]]; then
    echo "[seed-gcs] ERROR: size mismatch for ${f}: expected=${total_bytes} got=${got_bytes}" >&2
    return 1
  fi
  echo "[seed-gcs] OK ${f} (${got_bytes} bytes verified)"
}

for f in "${LARGE_MISSING[@]}"; do
  stream_large_composed "$f"
done

echo "[seed-gcs] Mirror complete: ${DEST}"
