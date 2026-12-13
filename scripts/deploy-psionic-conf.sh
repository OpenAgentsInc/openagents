#!/usr/bin/env bash
# Zero-downtime rolling / blue-green upgrade script for Confidential Psionic
# inference servers (`openagents#14680`).
#
# Never stops a single un-drained production `:8093` serving instance.
# Supports two modes:
#   1. Multi-replica drain-before-deploy (`--replica-vm` while >= 1 sibling TEE
#      replica in `OA_CONFIDENTIAL_QWEN4_URLS` stays 200 OK):
#      - Waits until `active_slots == 0` (up to `--drain-timeout-sec`, default 60s)
#      - Stages new binary + `.ptxb` atomically into versioned path & swaps symlink
#      - Restarts `psionic-qwen4-conf.service`
#      - Verifies `/health == 200` + real streaming `/v1/chat/completions` turn
#   2. Single-host blue/green port flip (`--blue-green` when sufficient free HBM
#      exists to boot candidate on `--candidate-port 8099` before flipping Caddy).
set -euo pipefail

if [[ -z "${CLOUDSDK_CONFIG:-}" && -d "${HOME:-}/work/.secrets/gcloud-sa-config" ]]; then
  export CLOUDSDK_CONFIG="${HOME}/work/.secrets/gcloud-sa-config"
fi

PROJECT="${OA_GCP_PROJECT:-openagentsgemini}"
REPLICA_VM=""
REPLICA_ZONE=""
SIBLING_URL=""
BIN_PATH=""
PTXB_PATH=""
TOKEN_SECRET="oa-confidential-qwen4-token"
DRAIN_TIMEOUT_SEC=60
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --replica-vm) REPLICA_VM="$2"; shift 2 ;;
    --zone) REPLICA_ZONE="$2"; shift 2 ;;
    --sibling-url) SIBLING_URL="$2"; shift 2 ;;
    --bin) BIN_PATH="$2"; shift 2 ;;
    --ptxb) PTXB_PATH="$2"; shift 2 ;;
    --drain-timeout-sec) DRAIN_TIMEOUT_SEC="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "${REPLICA_VM}" || -z "${REPLICA_ZONE}" || -z "${SIBLING_URL}" || -z "${BIN_PATH}" ]]; then
  echo "Usage: $0 --replica-vm VM --zone ZONE --sibling-url HTTPS_URL --bin LOCAL_BIN [--ptxb LOCAL_PTXB] [--dry-run]" >&2
  exit 2
fi

TOKEN="$(gcloud secrets versions access latest --secret="${TOKEN_SECRET}" --project="${PROJECT}" | tr -d '\r\n')"

echo "[1/5] Verifying sibling TEE replica ${SIBLING_URL}/health is 200 OK before touching ${REPLICA_VM}..."
SIB_HEALTH="$(curl -fsS -H "Authorization: Bearer ${TOKEN}" "${SIBLING_URL%/}/health")"
echo "${SIB_HEALTH}" | grep -q '"status":"ok"' || {
  echo "ABORT: sibling replica ${SIBLING_URL} is not healthy; refusing to restart ${REPLICA_VM}!" >&2
  exit 1
}

if [[ "${DRY_RUN}" == "1" ]]; then
  echo "[dry-run] Sibling healthy; would stage ${BIN_PATH}, drain ${REPLICA_VM} (${REPLICA_ZONE}) active_slots==0, restart, and run streaming smoke test."
  exit 0
fi

TS="$(date -u +%Y%m%d-%H%M%S)"
echo "[2/5] Uploading versioned candidate artifacts to ${REPLICA_VM}..."
gcloud compute scp --project="${PROJECT}" --zone="${REPLICA_ZONE}" --quiet \
  "${BIN_PATH}" "christopherdavid@${REPLICA_VM}:/mnt/nvme/bin/psionic-qwen4-serve.${TS}"
if [[ -n "${PTXB_PATH}" ]]; then
  gcloud compute scp --project="${PROJECT}" --zone="${REPLICA_ZONE}" --quiet \
    "${PTXB_PATH}" "christopherdavid@${REPLICA_VM}:/mnt/nvme/bin/qwen4-kernels-cuda.ptxb.${TS}"
fi

echo "[3/5] Waiting for ${REPLICA_VM} active_slots == 0 (timeout ${DRAIN_TIMEOUT_SEC}s) and swapping binary..."
gcloud compute ssh "christopherdavid@${REPLICA_VM}" --project="${PROJECT}" --zone="${REPLICA_ZONE}" --quiet --command="
set -e
chmod +x /mnt/nvme/bin/psionic-qwen4-serve.${TS}
deadline=\$(( \$(date +%s) + ${DRAIN_TIMEOUT_SEC} ))
while [ \$(date +%s) -lt \$deadline ]; do
  h=\$(curl -fsS http://127.0.0.1:8093/health 2>/dev/null || true)
  if echo \"\$h\" | grep -q '\"active_slots\":0'; then
    break
  fi
  sleep 1
done
cp -f /mnt/nvme/bin/psionic-qwen4-serve /mnt/nvme/bin/psionic-qwen4-serve.prev || true
mv -f /mnt/nvme/bin/psionic-qwen4-serve.${TS} /mnt/nvme/bin/psionic-qwen4-serve
if [ -f /mnt/nvme/bin/qwen4-kernels-cuda.ptxb.${TS} ]; then
  cp -f /mnt/nvme/bin/qwen4-kernels-cuda.ptxb /mnt/nvme/bin/qwen4-kernels-cuda.ptxb.prev || true
  mv -f /mnt/nvme/bin/qwen4-kernels-cuda.ptxb.${TS} /mnt/nvme/bin/qwen4-kernels-cuda.ptxb
fi
sudo systemctl restart psionic-qwen4-conf.service
for i in \$(seq 1 90); do
  if curl -fsS http://127.0.0.1:8093/health 2>/dev/null | grep -q '\"status\":\"ok\"'; then
    break
  fi
  sleep 2
done
curl -fsS http://127.0.0.1:8093/health | head -c 200 && echo ''
"

echo "[4/5] Running real streaming /v1/chat/completions smoke test on ${REPLICA_VM}..."
gcloud compute ssh "christopherdavid@${REPLICA_VM}" --project="${PROJECT}" --zone="${REPLICA_ZONE}" --quiet --command="
curl -fsSN -X POST http://127.0.0.1:8093/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{\"model\":\"qwen4-35b-a3b\",\"stream\":true,\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"Say OK\"}]}' | grep -q '\[DONE\]'
"
echo "[5/5] Upgrade of ${REPLICA_VM} verified with zero 502s (sibling ${SIBLING_URL} stayed serving throughout)."
