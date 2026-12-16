#!/usr/bin/env bash
# Idempotent 4-VM Confidential GPU Pipeline (PP=4) bootstrapper for lossless
# DeepSeek-V4.1-Flash-1214 (--zdr Plane 1 TEE over mutually attested RA-TLS, #14714).
set -euo pipefail

ENV_FILE=""
PROJECT="${GCP_PROJECT:-openagentsgemini}"
PREFIX="oa-conf-ds41-h100"
ZONE="us-east5-a"
PROFILE="h100-tdx" # h100-tdx | g4-sev
PORT="8094"
RATLS_PORT="9194"
MAX_SEQ="8192"
MAX_SLOTS="16"
ENABLE_HTTPS="1"
TOKEN_SECRET="oa-confidential-deepseek-token"
BIN_SRC_DIR=""
DRY_RUN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)       ENV_FILE="$2"; shift 2 ;;
    --project)        PROJECT="$2"; shift 2 ;;
    --prefix)         PREFIX="$2"; shift 2 ;;
    --zone)           ZONE="$2"; shift 2 ;;
    --profile)        PROFILE="$2"; shift 2 ;;
    --port)           PORT="$2"; shift 2 ;;
    --ratls-port)     RATLS_PORT="$2"; shift 2 ;;
    --max-seq)        MAX_SEQ="$2"; shift 2 ;;
    --max-slots)      MAX_SLOTS="$2"; shift 2 ;;
    --enable-https)   ENABLE_HTTPS="1"; shift ;;
    --no-https)       ENABLE_HTTPS="0"; shift ;;
    --token-secret)   TOKEN_SECRET="$2"; shift 2 ;;
    --bin-src-dir)    BIN_SRC_DIR="$2"; shift 2 ;;
    --dry-run)        DRY_RUN="1"; shift ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

if [[ -n "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  PROJECT="${PP4_PROJECT:-$PROJECT}"
  PROFILE="${PP4_PROFILE:-$PROFILE}"
  PREFIX="${PP4_PREFIX:-$PREFIX}"
  ZONE="${PP4_ZONE:-$ZONE}"
fi

REGION="${ZONE%-*}"
GCS_MODEL="gs://openagentsgemini-psionic-mirror-${REGION}/deepseek-v41-flash-1214"

if [[ "$PROFILE" == "g4-sev" ]]; then
  RANGES=("0:10" "10:20" "20:30" "30:40")
else
  RANGES=("0:10" "10:20" "20:31" "31:40")
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[bootstrap-pp4] DRY-RUN prefix=${PREFIX} zone=${ZONE} profile=${PROFILE} ranges=${RANGES[*]}"
  exit 0
fi

SSH_KEY="${HOME}/.ssh/google_compute_engine"
STAGE0_NAT="${PP4_STAGE0_NAT_IP:-}"
STAGE_IPS=("${PP4_STAGE0_IP:-}" "${PP4_STAGE1_IP:-}" "${PP4_STAGE2_IP:-}" "${PP4_STAGE3_IP:-}")

if [[ -z "$STAGE0_NAT" || -z "${STAGE_IPS[0]}" ]]; then
  STAGE0_NAT="$(gcloud compute instances describe "${PREFIX}-0" --project="$PROJECT" --zone="$ZONE" --format='value(networkInterfaces[0].accessConfigs[0].natIP)')"
  for s in 0 1 2 3; do
    STAGE_IPS[$s]="$(gcloud compute instances describe "${PREFIX}-${s}" --project="$PROJECT" --zone="$ZONE" --format='value(networkInterfaces[0].networkIP)')"
  done
fi

PEERS="${STAGE_IPS[0]}:${RATLS_PORT},${STAGE_IPS[1]}:${RATLS_PORT},${STAGE_IPS[2]}:${RATLS_PORT},${STAGE_IPS[3]}:${RATLS_PORT}"
echo "[bootstrap-pp4] Gang peers: ${PEERS} (Stage 0 NAT: ${STAGE0_NAT})"

run_stage_ssh() {
  local s="$1"; shift
  if [[ "$s" == "0" ]]; then
    ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "christopherdavid@${STAGE0_NAT}" "$@"
  else
    ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no \
      -o ProxyCommand="ssh -i ${SSH_KEY} -o StrictHostKeyChecking=no -W %h:%p christopherdavid@${STAGE0_NAT}" \
      "christopherdavid@${STAGE_IPS[$s]}" "$@"
  fi
}

copy_to_stage() {
  local s="$1" src="$2" dst="$3"
  if [[ "$s" == "0" ]]; then
    scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$src" "christopherdavid@${STAGE0_NAT}:${dst}"
  else
    scp -i "$SSH_KEY" -o StrictHostKeyChecking=no \
      -o ProxyCommand="ssh -i ${SSH_KEY} -o StrictHostKeyChecking=no -W %h:%p christopherdavid@${STAGE0_NAT}" \
      "$src" "christopherdavid@${STAGE_IPS[$s]}:${dst}"
  fi
}

if [[ -n "$BIN_SRC_DIR" ]]; then
  for s in 0 1 2 3; do
    run_stage_ssh "$s" "mkdir -p /mnt/nvme/bin /mnt/nvme/etc"
    copy_to_stage "$s" "${BIN_SRC_DIR}/psionic-deepseek-serve" "/mnt/nvme/bin/psionic-deepseek-serve.new"
    copy_to_stage "$s" "${BIN_SRC_DIR}/deepseek-kernels-cuda.ptxb" "/mnt/nvme/bin/deepseek-kernels-cuda.ptxb.new"
    run_stage_ssh "$s" "chmod +x /mnt/nvme/bin/psionic-deepseek-serve.new && mv -f /mnt/nvme/bin/psionic-deepseek-serve.new /mnt/nvme/bin/psionic-deepseek-serve && mv -f /mnt/nvme/bin/deepseek-kernels-cuda.ptxb.new /mnt/nvme/bin/deepseek-kernels-cuda.ptxb"
  done
fi

for s in 0 1 2 3; do
  lr="${RANGES[$s]}"
  echo "[bootstrap-pp4] Configuring Stage ${s} (${STAGE_IPS[$s]}, layers ${lr})..."
  run_stage_ssh "$s" "
set -euo pipefail
sudo nvidia-smi conf-compute -f | grep -q 'CC status: ON'
sudo cryptsetup status oa_ephemeral_crypt | grep -q 'is active'
sudo mkdir -p /sys/kernel/config/tsm/report/oa_ds41_stage_${s}
sudo chown -R \$USER:\$USER /sys/kernel/config/tsm/report/oa_ds41_stage_${s}
sudo chmod 0777 /sys/kernel/config/tsm/report || true
mkdir -p /mnt/nvme/bin /mnt/nvme/etc /mnt/nvme/raw-1214

if [ '${s}' = '3' ] && [ ! -f /mnt/nvme/raw-1214/model-00002-of-00048.safetensors ]; then
  gcloud storage cp '${GCS_MODEL}/model-00002-of-00048.safetensors' /mnt/nvme/raw-1214/
fi

AUTH_ARGS=''
if [ '${s}' = '0' ]; then
  if [ ! -s /mnt/nvme/etc/auth.token ]; then
    tok=\$(gcloud secrets versions access latest --secret='${TOKEN_SECRET}' --project='${PROJECT}' 2>/dev/null || true)
    if [ -z \"\$tok\" ]; then
      tok=\$(openssl rand -hex 32)
      gcloud secrets describe '${TOKEN_SECRET}' --project='${PROJECT}' >/dev/null 2>&1 || \
        gcloud secrets create '${TOKEN_SECRET}' --replication-policy=automatic --project='${PROJECT}'
      printf '%s' \"\$tok\" | gcloud secrets versions add '${TOKEN_SECRET}' --data-file=- --project='${PROJECT}'
    fi
    umask 077
    printf '%s' \"\$tok\" > /mnt/nvme/etc/auth.token
  fi
  AUTH_ARGS='--host 127.0.0.1 --port ${PORT} --auth-token-file /mnt/nvme/etc/auth.token'
fi

cat <<UNIT | sudo tee /etc/systemd/system/psionic-deepseek-pp4.service >/dev/null
[Unit]
Description=Psionic Confidential DeepSeek-V4.1-Flash-1214 PP=4 Stage ${s} (--zdr RA-TLS)
After=network-online.target

[Service]
Type=simple
User=\$USER
ExecStartPre=+/bin/sh -c 'echo 1 > /proc/sys/vm/compact_memory 2>/dev/null || true; /usr/bin/nvidia-smi -pm 1 >/dev/null 2>&1 || true; /usr/bin/nvidia-smi conf-compute -srs 1 >/dev/null 2>&1 || true; mkdir -p /sys/kernel/config/tsm/report/oa_ds41_stage_${s} && chown -R \$USER:\$USER /sys/kernel/config/tsm/report/oa_ds41_stage_${s} && chmod 0777 /sys/kernel/config/tsm/report || true'
ExecStart=/mnt/nvme/bin/psionic-deepseek-serve --model /mnt/nvme/raw-1214 --kernels /mnt/nvme/bin/deepseek-kernels-cuda.ptxb --pp-stage ${s} --pp-peers ${PEERS} --layer-range ${lr} --max-seq ${MAX_SEQ} --max-slots ${MAX_SLOTS} --dspark --zdr \${AUTH_ARGS}
Restart=always
RestartSec=2
LimitMEMLOCK=infinity
StandardOutput=null
StandardError=null

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now psionic-deepseek-pp4.service
sudo systemctl restart psionic-deepseek-pp4.service
"
done

if [[ "$ENABLE_HTTPS" == "1" ]]; then
  DASH_IP="${STAGE0_NAT//./-}"
  run_stage_ssh 0 "
set -euo pipefail
cat <<CADDY | sudo tee /etc/caddy/Caddyfile >/dev/null
{
  auto_https disable_redirects
}
https://${DASH_IP}.sslip.io {
  log {
    output discard
  }
  reverse_proxy 127.0.0.1:${PORT} {
    header_up Host 127.0.0.1:${PORT}
    flush_interval -1
  }
}
CADDY
sudo systemctl enable --now caddy
sudo systemctl reload caddy || sudo systemctl restart caddy
"
  echo "[bootstrap-pp4] Zero-log Caddy TLS active at https://${DASH_IP}.sslip.io"
fi
