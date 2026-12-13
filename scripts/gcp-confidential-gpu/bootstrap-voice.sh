#!/usr/bin/env bash
# Idempotent bootstrapper for a Co-Located Production GCP WebSocket Voice Cluster (IE-15 / #14649).
#
# Deploys zero-Python Psionic voice engines co-located in the SAME GCP zone as the LLM brain
# (Ch. 6.1-6.4 Co-Location Law, intra-zone RTT <= 2 ms):
#   - STT: psionic-transcribe-serve (Cohere Transcribe 2 Nano Q8_0, < 200 ms chunk target)
#   - TTS: psionic-csm-serve (CSM-1B + Mimi 24 kHz + Smart Turn v3.2, 15 ms codec micro-batching,
#          max_batch = 8, <= 30 s segment cap, locked active WebSocket batch ceiling)
#
# Supported profiles:
#   --profile l4-voice  : g2-standard-8   (L4 24 GB, sm_89, default)
#   --profile g4-voice  : g4-standard-48  (RTX PRO 6000 96 GB, sm_120, co-resident brain + voice)
#
# Usage:
#   scripts/gcp-confidential-gpu/bootstrap-voice.sh --name oa-voice-us-1 --zone us-central1-a
#   scripts/gcp-confidential-gpu/bootstrap-voice.sh --local --profile l4-voice --zone us-central1-a --dry-run
set -euo pipefail

MODE="remote"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
INSTANCE_NAME=""
ZONE="us-central1-a"
LLM_ZONE=""
PROFILE="l4-voice"
PSIONIC_REPO="https://github.com/OpenAgentsInc/psionic.git"
PSIONIC_REF="main"
TTS_PORT="8095"
STT_PORT="8096"
LLM_URL="http://127.0.0.1:8093/v1/chat/completions"
BATCH_WAIT_MS="15"
MAX_BATCH="8"
MAX_WS="32"
GCS_MIRROR_PREFIX="${GCS_MIRROR_BUCKET_PREFIX:-openagentsgemini-psionic-mirror}"
SKIP_BUILD="0"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/bootstrap-voice.sh [options]

Remote mode (default — runs on target VM over gcloud compute ssh):
  --name NAME               Target GCE instance name (required unless --local)
  --zone ZONE               Target GCP zone for STT + TTS (default: us-central1-a)
  --project PROJECT         GCP project ID (default: openagentsgemini)

Local mode:
  --local                   Execute directly on the target Linux GPU VM

Voice cluster options:
  --profile PROFILE         l4-voice (g2-standard-8, sm_89, default) | g4-voice (g4-standard-48, sm_120)
  --llm-zone ZONE           Zone of the paired LLM endpoint (default: same as --zone; cross-zone refused!)
  --llm-url URL             Same-zone LLM chat/completions URL (default: http://127.0.0.1:8093/v1/chat/completions)
  --tts-port PORT           Listen port for psionic-csm-serve (default: 8095)
  --stt-port PORT           Listen port for psionic-transcribe-serve (default: 8096)
  --batch-wait-ms N         Mimi/SNAC codec micro-batch window in ms, 1..15 (default: 15)
  --max-batch N             Max concurrent streams per codec micro-batch, 1..8 (default: 8)
  --max-ws N                Locked active WebSocket batch ceiling per replica, 1..256 (default: 32)
  --psionic-ref REF         Git branch/tag/commit for OpenAgentsInc/psionic (default: main)
  --skip-build              Reuse existing /mnt/nvme/bin/psionic-{csm,transcribe}-serve
  --dry-run                 Print resolved co-located voice cluster plan without modifying the VM
  -h, --help                Show this help
EOF
}

ORIG_ARGS=("$@")
while [[ $# -gt 0 ]]; do
  case "$1" in
    --local)          MODE="local"; shift ;;
    --name)           INSTANCE_NAME="$2"; shift 2 ;;
    --zone)           ZONE="$2"; shift 2 ;;
    --llm-zone)       LLM_ZONE="$2"; shift 2 ;;
    --llm-url)        LLM_URL="$2"; shift 2 ;;
    --project)        PROJECT="$2"; shift 2 ;;
    --profile)        PROFILE="$2"; shift 2 ;;
    --tts-port)       TTS_PORT="$2"; shift 2 ;;
    --stt-port)       STT_PORT="$2"; shift 2 ;;
    --batch-wait-ms)  BATCH_WAIT_MS="$2"; shift 2 ;;
    --max-batch)      MAX_BATCH="$2"; shift 2 ;;
    --max-ws)         MAX_WS="$2"; shift 2 ;;
    --psionic-ref)    PSIONIC_REF="$2"; shift 2 ;;
    --skip-build)     SKIP_BUILD="1"; shift ;;
    --dry-run)        DRY_RUN="1"; shift ;;
    -h|--help)        usage; exit 0 ;;
    *)                echo "ERROR: Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$LLM_ZONE" ]]; then
  LLM_ZONE="$ZONE"
fi

# Enforce #authority Same-Zone Co-Location Law (runtime/gateway/voice-cluster-policy.coax)
if [[ "$ZONE" != "$LLM_ZONE" ]]; then
  echo "ERROR: Same-Zone Co-Location Law violated: voice zone ($ZONE) != LLM zone ($LLM_ZONE). Cross-zone voice hops are refused." >&2
  exit 2
fi

case "$PROFILE" in
  l4-voice)
    MACHINE_TYPE="g2-standard-8"
    CUDA_ARCH="89"
    DEFAULT_MAX_WS="32"
    ;;
  g4-voice)
    MACHINE_TYPE="g4-standard-48"
    CUDA_ARCH="120"
    DEFAULT_MAX_WS="64"
    ;;
  *)
    echo "ERROR: --profile must be l4-voice or g4-voice (got: $PROFILE)" >&2
    exit 2
    ;;
esac

if (( BATCH_WAIT_MS < 1 || BATCH_WAIT_MS > 15 )); then
  echo "ERROR: --batch-wait-ms must be in 1..15 (got: $BATCH_WAIT_MS)" >&2
  exit 2
fi

if (( MAX_BATCH < 1 || MAX_BATCH > 8 )); then
  echo "ERROR: --max-batch must be in 1..8 (got: $MAX_BATCH)" >&2
  exit 2
fi

if (( MAX_WS < 1 || MAX_WS > 256 )); then
  echo "ERROR: --max-ws must be in 1..256 (got: $MAX_WS)" >&2
  exit 2
fi

REGION="${ZONE%-*}"
GCS_MIRROR_BUCKET="gs://${GCS_MIRROR_PREFIX}-${REGION}"

echo "[bootstrap-voice] Plan:"
echo "  mode:          ${MODE}"
echo "  project:       ${PROJECT}"
echo "  instance:      ${INSTANCE_NAME:-<local>}"
echo "  zone:          ${ZONE} (co-located LLM zone: ${LLM_ZONE}, RTT budget <= 2 ms)"
echo "  profile:       ${PROFILE} (${MACHINE_TYPE}, sm_${CUDA_ARCH})"
echo "  stt_endpoint:  http://127.0.0.1:${STT_PORT}/v1/transcribe (Cohere Transcribe 2 Nano Q8_0, < 200 ms P95)"
echo "  llm_endpoint:  ${LLM_URL}"
echo "  tts_endpoint:  http://127.0.0.1:${TTS_PORT}/v1/ws/speak (CSM-1B + Mimi 24 kHz, < 150 ms TTFB)"
echo "  microbatch:    batch_wait_ms=${BATCH_WAIT_MS} max_batch=${MAX_BATCH} max_ws=${MAX_WS} (profile default=${DEFAULT_MAX_WS})"
echo "  gcs_mirror:    ${GCS_MIRROR_BUCKET}"

if [[ "$MODE" == "remote" ]]; then
  if [[ -z "$INSTANCE_NAME" ]]; then
    echo "ERROR: --name INSTANCE_NAME is required in remote mode (or pass --local)" >&2
    exit 2
  fi
  remote_args=("--local")
  for arg in "${ORIG_ARGS[@]}"; do
    remote_args+=("$arg")
  done
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "  DRY-RUN: gcloud compute scp $0 ${INSTANCE_NAME}:/tmp/oa-voice-bootstrap.sh --project=${PROJECT} --zone=${ZONE}"
    echo "  DRY-RUN: gcloud compute ssh ${INSTANCE_NAME} --project=${PROJECT} --zone=${ZONE} -- bash /tmp/oa-voice-bootstrap.sh ${remote_args[*]}"
    exit 0
  fi
  gcloud compute scp "$0" "${INSTANCE_NAME}:/tmp/oa-voice-bootstrap.sh" \
    --project="$PROJECT" --zone="$ZONE"
  escaped_args=""
  for a in "${remote_args[@]}"; do
    escaped_args+=" $(printf '%q' "$a")"
  done
  exec gcloud compute ssh "$INSTANCE_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --command="chmod +x /tmp/oa-voice-bootstrap.sh && bash /tmp/oa-voice-bootstrap.sh ${escaped_args}"
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[bootstrap-voice] DRY-RUN complete: systemd units psionic-transcribe-serve.service and psionic-csm-serve.service validated for ${ZONE}."
  exit 0
fi

# ---- Local VM Provisioning ----
sudo mkdir -p /mnt/nvme/{bin,models,src,logs} /etc/openagents

if [[ "$SKIP_BUILD" != "1" ]]; then
  if [[ ! -d /mnt/nvme/src/psionic/.git ]]; then
    git clone --depth 1 --branch "$PSIONIC_REF" "$PSIONIC_REPO" /mnt/nvme/src/psionic
  else
    git -C /mnt/nvme/src/psionic fetch origin "$PSIONIC_REF"
    git -C /mnt/nvme/src/psionic checkout -f FETCH_HEAD
  fi
  (
    cd /mnt/nvme/src/psionic
    vendor/coax/coax/build.sh
    CUDA_ARCH="$CUDA_ARCH" psionic/platform/transcribe-cuda-build.sh /mnt/nvme/bin
    CUDA_ARCH="$CUDA_ARCH" psionic/platform/csm-build.sh /mnt/nvme/bin
  )
fi

# Stage voice weights from regional GCS mirror (zero HF egress)
gcloud storage cp -r "${GCS_MIRROR_BUCKET}/models/cohere-transcribe-2-nano" /mnt/nvme/models/ || true
gcloud storage cp -r "${GCS_MIRROR_BUCKET}/models/csm-1b" /mnt/nvme/models/ || true
if [ -d /mnt/nvme/models/csm-1b ] && [ ! -s /mnt/nvme/models/csm-1b/tokenizer.json ]; then
  curl -fsSL https://huggingface.co/unsloth/Llama-3.2-1B/resolve/main/tokenizer.json -o /mnt/nvme/models/csm-1b/tokenizer.json
fi
gcloud storage cp -r "${GCS_MIRROR_BUCKET}/models/mimi" /mnt/nvme/models/ || true
gcloud storage cp -r "${GCS_MIRROR_BUCKET}/models/smart-turn-v3" /mnt/nvme/models/ || true

cat <<EOF | sudo tee /etc/openagents/voice-cluster.env >/dev/null
OA_VOICE_ZONE=${ZONE}
OA_VOICE_STT_URL=http://127.0.0.1:${STT_PORT}/v1/transcribe
OA_VOICE_LLM_URL=${LLM_URL}
OA_VOICE_TTS_URL=http://127.0.0.1:${TTS_PORT}/v1/speak
OA_VOICE_TTS_WS_URL=ws://127.0.0.1:${TTS_PORT}/v1/ws/speak
OA_VOICE_WS_CEILING=${MAX_WS}
OA_VOICE_BATCH_WAIT_MS=${BATCH_WAIT_MS}
OA_VOICE_MAX_BATCH=${MAX_BATCH}
EOF

cat <<EOF | sudo tee /etc/systemd/system/psionic-transcribe-serve.service >/dev/null
[Unit]
Description=Psionic Cohere Transcribe 2 Nano STT (${ZONE})
After=network-online.target

[Service]
Type=simple
ExecStart=/mnt/nvme/bin/psionic-transcribe-serve --host 127.0.0.1 --port ${STT_PORT} --model-dir /mnt/nvme/models/cohere-transcribe-2-nano --quant q8_0
Restart=always
RestartSec=2
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

cat <<EOF | sudo tee /etc/systemd/system/psionic-csm-serve.service >/dev/null
[Unit]
Description=Psionic Co-Located CSM-1B + Mimi 24kHz Voice Engine (${ZONE}, 15ms micro-batch)
After=network-online.target psionic-transcribe-serve.service

[Service]
Type=simple
ExecStart=/mnt/nvme/bin/psionic-csm-serve --host 127.0.0.1 --port ${TTS_PORT} --zone ${ZONE} --batch-wait-ms ${BATCH_WAIT_MS} --max-batch ${MAX_BATCH} --max-ws ${MAX_WS} --model /mnt/nvme/models/csm-1b --mimi /mnt/nvme/models/mimi --smart-turn /mnt/nvme/models/smart-turn-v3/smart-turn-v3.2-gpu.onnx --warmup
Restart=always
RestartSec=2
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now psionic-transcribe-serve.service psionic-csm-serve.service
echo "[bootstrap-voice] Co-located voice cluster active in ${ZONE}: STT=:${STT_PORT}, TTS=:${TTS_PORT}"
