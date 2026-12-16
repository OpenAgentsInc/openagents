#!/usr/bin/env bash
# Bootstrap zero-Python `psionic-deepseek-tpu-serve` across all workers of a Cloud TPU slice
# (v5p-8, v6e-16, v5litepod-64) or Ironwood GCE VM (v7x-4), installing systemd coordinator
# (worker 0) and worker (workers 1..N-1) units, Bearer auth, optional Caddy TLS reverse proxy,
# and budget guardrails.
#
# Usage:
#   scripts/gcp-tpu-deepseek/bootstrap.sh --name ds41f-verify-1 --zone us-east5-a --profile v5p-8
#   scripts/gcp-tpu-deepseek/bootstrap.sh --name oa-serve-deepseek-1 --zone us-central1-a --profile v6e-16 \
#     --max-slots 8 --dpa-ways 1 --l3-cache-dir /tmp/ds41f-l3 --domain deepseek-tpu.openagents.com
set -euo pipefail

export SSH_CONNECTION=1

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

PROJECT="${GCP_PROJECT:-openagentsgemini}"
SLICE_NAME=""
ZONE=""
PROFILE="v5p-8"
PSIONIC_DIR="${PSIONIC_DIR:-$REPO_ROOT/vendor/psionic}"
COAX_BIN="${COAX_BIN:-$REPO_ROOT/vendor/coax/coax/bin/coax}"
COAX_LIB="${COAX_LIB:-$REPO_ROOT/vendor/coax/coax/lib}"

MODEL_DIR="gs://openagentsgemini-psionic-mirror-us-east5/deepseek-v41-flash-1214"
LORA_SAFETENSORS=""
LORA_SCALE=""
MODEL_ID=""
MODEL_FAMILY=""
SERVE_PORT="8092"
COORD_PORT="29500"
BIND_HOST="127.0.0.1"
TP_WAYS=""
EP_WAYS=""
DPA_WAYS=""
MAX_SLOTS=""
MAX_SEQ=""
MAX_COMP_SEQ=""
ENABLE_DSPARK="1"
SHARDED_ENGRAM=""
SKIP_ADMIT=""
L3_CACHE_DIR=""
L3_MAX_GIB="64"
BUDGET_USD_CENTS="2500"
CHIP_HOURLY_CENTS=""
AUTH_TOKEN="${OA_TPU_DEEPSEEK_TOKEN:-}"
DOMAIN=""
ALLOW_HOST=""
PYLON_PROVIDER=""
PYLON_SLUG=""
PYLON_LABEL=""
PYLON_MODEL_DIGEST=""
PYLON_TTL="90"
PYLON_SLOTS=""
START_SERVICE="1"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-tpu-deepseek/bootstrap.sh --name NAME --zone ZONE [options]

Required:
  --name NAME                  TPU slice or v7x-4 VM name
  --zone ZONE                  GCP zone

Options:
  --project PROJECT            GCP project (default: openagentsgemini)
  --profile PROFILE            v5p-8 | v6e-16 | v5litepod-64 | v7x-4 (default: v5p-8)
  --psionic-dir PATH           Local psionic checkout (default: vendor/psionic)
  --model-dir URI              GCS or local checkpoint dir (default: gs://openagentsgemini-psionic-mirror-us-east5/deepseek-v41-flash-1214)
  --lora-safetensors URI       Optional PEFT attention LoRA safetensors URI/path merged in FP64 -> BF16
  --lora-scale SCALE           Optional LoRA scale multiplier (default: 1.0)
  --model-id ID                Optional model ID reported on /health
  --model-family FAMILY        Optional model family reported on /health (e.g. deepseek_v41_uncensored)
  --port PORT                  HTTP listen port on worker 0 (default: 8092)
  --coord-port PORT            Multi-host coordinator TCP port (default: 29500)
  --bind-host HOST             HTTP bind address (default: 127.0.0.1; set 0.0.0.0 if no Caddy)
  --tp N                       Tensor parallel ways override
  --ep N                       Expert parallel ways override
  --dpa-ways N                 Data-parallel attention ways (default: 1)
  --max-slots N                Continuous batch max concurrent slots
  --max-seq N                  Max total sequence tokens (default: 8192)
  --max-comp-seq N             Max compressed KV tokens (default: 8192)
  --dspark / --no-dspark       Enable/disable DSpark speculative decoding (default: --dspark)
  --sharded-engram / --no-sharded-engram
                               Shard 202.8 GB host-RAM Engram across workers (default: --sharded-engram)
  --skip-admit / --no-skip-admit
                               Bypass conservative FP8 HBM admission check when runtime repacks FP4 (default: on for v5litepod-64)
  --l3-cache-dir DIR           Optional NVMe L3 KV prefix cache directory
  --l3-max-gib N               L3 cache cap in GiB (default: 64)
  --budget-usd-cents CENTS     Hard session spend guardrail in cents (default: 2500 = $25)
  --chip-hourly-cents CENTS    Per-chip hourly cost in cents (auto-set per profile if omitted)
  --auth-token TOKEN           Bearer auth token (auto-generated if omitted and env unset)
  --domain FQDN                Optional Caddy HTTPS reverse proxy domain (:443 -> 127.0.0.1:PORT)
  --allow-host HOST            Optional HTTP Host header allowlist
  --pylon-provider URL         Optional Plane 3 / Pylon registration control-plane URL
  --pylon-slug SLUG            Optional Pylon slug
  --pylon-label LABEL          Optional Pylon label
  --pylon-model-digest DIGEST  Optional Pylon weight digest
  --pylon-ttl SEC              Optional Pylon heartbeat TTL (default: 90)
  --pylon-slots N              Optional Pylon advertised slots
  --no-start                   Compile and install systemd unit without starting it yet
  --dry-run                    Print build/deploy plan without modifying remote hosts
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)               SLICE_NAME="$2"; shift 2 ;;
    --zone)               ZONE="$2"; shift 2 ;;
    --project)            PROJECT="$2"; shift 2 ;;
    --profile)            PROFILE="$2"; shift 2 ;;
    --psionic-dir)        PSIONIC_DIR="$2"; shift 2 ;;
    --model-dir)          MODEL_DIR="$2"; shift 2 ;;
    --lora-safetensors)   LORA_SAFETENSORS="$2"; shift 2 ;;
    --lora-scale)         LORA_SCALE="$2"; shift 2 ;;
    --model-id)           MODEL_ID="$2"; shift 2 ;;
    --model-family)       MODEL_FAMILY="$2"; shift 2 ;;
    --port)               SERVE_PORT="$2"; shift 2 ;;
    --coord-port)         COORD_PORT="$2"; shift 2 ;;
    --bind-host)          BIND_HOST="$2"; shift 2 ;;
    --tp)                 TP_WAYS="$2"; shift 2 ;;
    --ep)                 EP_WAYS="$2"; shift 2 ;;
    --dpa-ways)           DPA_WAYS="$2"; shift 2 ;;
    --max-slots)          MAX_SLOTS="$2"; shift 2 ;;
    --max-seq)            MAX_SEQ="$2"; shift 2 ;;
    --max-comp-seq)       MAX_COMP_SEQ="$2"; shift 2 ;;
    --dspark)             ENABLE_DSPARK="1"; shift ;;
    --no-dspark)          ENABLE_DSPARK="0"; shift ;;
    --sharded-engram)     SHARDED_ENGRAM="1"; shift ;;
    --no-sharded-engram)  SHARDED_ENGRAM="0"; shift ;;
    --skip-admit)         SKIP_ADMIT="1"; shift ;;
    --no-skip-admit)      SKIP_ADMIT="0"; shift ;;
    --l3-cache-dir)       L3_CACHE_DIR="$2"; shift 2 ;;
    --l3-max-gib)         L3_MAX_GIB="$2"; shift 2 ;;
    --budget-usd-cents)   BUDGET_USD_CENTS="$2"; shift 2 ;;
    --chip-hourly-cents)  CHIP_HOURLY_CENTS="$2"; shift 2 ;;
    --auth-token)         AUTH_TOKEN="$2"; shift 2 ;;
    --domain)             DOMAIN="$2"; shift 2 ;;
    --allow-host)         ALLOW_HOST="$2"; shift 2 ;;
    --pylon-provider)     PYLON_PROVIDER="$2"; shift 2 ;;
    --pylon-slug)         PYLON_SLUG="$2"; shift 2 ;;
    --pylon-label)        PYLON_LABEL="$2"; shift 2 ;;
    --pylon-model-digest) PYLON_MODEL_DIGEST="$2"; shift 2 ;;
    --pylon-ttl)          PYLON_TTL="$2"; shift 2 ;;
    --pylon-slots)        PYLON_SLOTS="$2"; shift 2 ;;
    --no-start)           START_SERVICE="0"; shift ;;
    --dry-run)            DRY_RUN="1"; shift ;;
    -h|--help)            usage; exit 0 ;;
    *)                    echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$SLICE_NAME" || -z "$ZONE" ]]; then
  echo "ERROR: --name and --zone are required." >&2
  usage >&2
  exit 2
fi

case "$PROFILE" in
  v5p-8)
    NUM_NODES="1"
    TP_WAYS="${TP_WAYS:-4}"
    DPA_WAYS="${DPA_WAYS:-1}"
    EP_WAYS="${EP_WAYS:-4}"
    MAX_SLOTS="${MAX_SLOTS:-4}"
    SHARDED_ENGRAM="${SHARDED_ENGRAM:-0}"
    CHIP_HOURLY_CENTS="${CHIP_HOURLY_CENTS:-126}"
    ;;
  v6e-16)
    NUM_NODES="4"
    TP_WAYS="${TP_WAYS:-8}"
    DPA_WAYS="${DPA_WAYS:-1}"
    EP_WAYS="${EP_WAYS:-16}"
    MAX_SLOTS="${MAX_SLOTS:-8}"
    SHARDED_ENGRAM="${SHARDED_ENGRAM:-1}"
    SKIP_ADMIT="${SKIP_ADMIT:-0}"
    CHIP_HOURLY_CENTS="${CHIP_HOURLY_CENTS:-81}"
    ;;
  v5litepod-64)
    NUM_NODES="16"
    TP_WAYS="${TP_WAYS:-8}"
    DPA_WAYS="${DPA_WAYS:-1}"
    EP_WAYS="${EP_WAYS:-64}"
    MAX_SLOTS="${MAX_SLOTS:-3}"
    MAX_SEQ="${MAX_SEQ:-1048576}"
    MAX_COMP_SEQ="${MAX_COMP_SEQ:-1048576}"
    SHARDED_ENGRAM="${SHARDED_ENGRAM:-1}"
    SKIP_ADMIT="${SKIP_ADMIT:-1}"
    CHIP_HOURLY_CENTS="${CHIP_HOURLY_CENTS:-36}"
    ;;
  v7x-4)
    NUM_NODES="1"
    TP_WAYS="${TP_WAYS:-8}"
    DPA_WAYS="${DPA_WAYS:-1}"
    EP_WAYS="${EP_WAYS:-8}"
    MAX_SLOTS="${MAX_SLOTS:-4}"
    SHARDED_ENGRAM="${SHARDED_ENGRAM:-0}"
    CHIP_HOURLY_CENTS="${CHIP_HOURLY_CENTS:-450}"
    ;;
  *)
    echo "ERROR: unsupported --profile '$PROFILE'" >&2
    exit 2
    ;;
esac

MAX_SEQ="${MAX_SEQ:-8192}"
MAX_COMP_SEQ="${MAX_COMP_SEQ:-8192}"

if [[ -z "$AUTH_TOKEN" ]]; then
  AUTH_TOKEN="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
fi

COMMON_FLAGS=(
  "--model-dir" "$MODEL_DIR"
  "--cache-dir" "/opt/openagents/ds41f/xla-cache"
  "--io-threads" "64"
  "--tp" "$TP_WAYS"
  "--ep-ways" "$EP_WAYS"
  "--dpa-ways" "$DPA_WAYS"
  "--max-slots" "$MAX_SLOTS"
  "--max-seq" "$MAX_SEQ"
  "--max-comp-seq" "$MAX_COMP_SEQ"
  "--budget-usd-cents" "$BUDGET_USD_CENTS"
  "--chip-hourly-cents" "$CHIP_HOURLY_CENTS"
)
if [[ -n "$LORA_SAFETENSORS" ]]; then
  COMMON_FLAGS+=("--lora-safetensors" "$LORA_SAFETENSORS")
fi
if [[ -n "$LORA_SCALE" ]]; then
  COMMON_FLAGS+=("--lora-scale" "$LORA_SCALE")
fi
if [[ -n "$MODEL_ID" ]]; then
  COMMON_FLAGS+=("--model-id" "$MODEL_ID")
fi
if [[ -n "$MODEL_FAMILY" ]]; then
  COMMON_FLAGS+=("--model-family" "$MODEL_FAMILY")
fi
if [[ "$ENABLE_DSPARK" == "1" ]]; then
  COMMON_FLAGS+=("--dspark")
else
  COMMON_FLAGS+=("--no-dspark")
fi
if [[ "$SHARDED_ENGRAM" == "1" ]]; then
  COMMON_FLAGS+=("--sharded-engram")
else
  COMMON_FLAGS+=("--no-sharded-engram")
fi
if [[ "${SKIP_ADMIT:-0}" == "1" ]]; then
  COMMON_FLAGS+=("--skip-admit")
fi
if [[ -n "$L3_CACHE_DIR" ]]; then
  COMMON_FLAGS+=("--l3-cache-dir" "$L3_CACHE_DIR" "--l3-max-gib" "$L3_MAX_GIB")
fi
if [[ -n "$ALLOW_HOST" ]]; then
  COMMON_FLAGS+=("--allow-host" "$ALLOW_HOST")
fi
if [[ -n "$PYLON_PROVIDER" ]]; then
  COMMON_FLAGS+=("--pylon-provider" "$PYLON_PROVIDER" "--pylon-ttl" "$PYLON_TTL")
  [[ -n "$PYLON_SLUG" ]] && COMMON_FLAGS+=("--pylon-slug" "$PYLON_SLUG")
  [[ -n "$PYLON_LABEL" ]] && COMMON_FLAGS+=("--pylon-label" "$PYLON_LABEL")
  [[ -n "$PYLON_MODEL_DIGEST" ]] && COMMON_FLAGS+=("--pylon-model-digest" "$PYLON_MODEL_DIGEST")
  [[ -n "$PYLON_SLOTS" ]] && COMMON_FLAGS+=("--pylon-slots" "$PYLON_SLOTS")
fi

echo "[bootstrap] Plan:"
echo "  slice:      ${SLICE_NAME} (${PROFILE}, ${NUM_NODES} host(s), ${ZONE}, ${PROJECT})"
echo "  model-dir:  ${MODEL_DIR}"
echo "  topology:   TP=${TP_WAYS} EP=${EP_WAYS} DPA=${DPA_WAYS} max_slots=${MAX_SLOTS} max_seq=${MAX_SEQ} dspark=${ENABLE_DSPARK} sharded_engram=${SHARDED_ENGRAM}"
echo "  listen:     ${BIND_HOST}:${SERVE_PORT} (coord=${COORD_PORT}, domain=${DOMAIN:-none})"
echo "  budget:     ${BUDGET_USD_CENTS} cents (${CHIP_HOURLY_CENTS} cents/chip-hr)"
echo "  auth-token: ${AUTH_TOKEN:0:8}... (len=${#AUTH_TOKEN})"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "  [DRY-RUN] common flags: ${COMMON_FLAGS[*]}"
  exit 0
fi

# 1. Pre-emit portable C11 + header from Coax locally so TPU workers compile with gcc/g++ only (zero Python, zero Coax bootstrap needed on TPU).
STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oa-ds41f-stage.XXXXXX")"
trap 'rm -rf "$STAGE_DIR"' EXIT

OUT_EMIT_DIR="$STAGE_DIR/build/deepseek-tpu-serve"
mkdir -p "$OUT_EMIT_DIR" "$STAGE_DIR/psionic/platform"

if [[ -x "$COAX_BIN" ]]; then
  echo "[bootstrap] Emitting deepseek-serve-tpu-coax.{c,h} locally via ${COAX_BIN}..."
  EMIT_ONLY=1 COAX_BIN="$COAX_BIN" COAX_LIB="$COAX_LIB" OUT_DIR="$OUT_EMIT_DIR" \
    "$PSIONIC_DIR/psionic/platform/deepseek-tpu-serve-build.sh"
else
  echo "ERROR: local coax compiler not found at $COAX_BIN (run vendor/coax/coax/build.sh first)." >&2
  exit 1
fi

for f in \
  deepseek-tpu-serve-build.sh \
  deepseek-tpu-serve.cc \
  deepseek-v41-serve.h \
  tpu-host.h tpu-host.c \
  tpu-gcs-peer.h tpu-gcs-peer.c \
  tpu-deepseek-loader.h tpu-deepseek-loader.c \
  batch-scheduler.h batch-scheduler.c \
  l3-cache.h l3-cache.c \
  pjrt_c_api.h \
  safetensors.h \
  bpe-tokenizer.h \
  pylon-client.h \
  http-common.h
do
  if [[ -f "$PSIONIC_DIR/psionic/platform/$f" ]]; then
    cp "$PSIONIC_DIR/psionic/platform/$f" "$STAGE_DIR/psionic/platform/$f"
  fi
done
# Include any transitive headers & vendored PJRT C API headers referenced by deepseek-tpu-serve.cc or loader
cp "$PSIONIC_DIR/psionic/platform/"*.h "$STAGE_DIR/psionic/platform/" 2>/dev/null || true
if [[ -d "$PSIONIC_DIR/psionic/platform/third_party" ]]; then
  cp -R "$PSIONIC_DIR/psionic/platform/third_party" "$STAGE_DIR/psionic/platform/third_party"
fi

# Stage verified Engram token map (`engram-map.u32`) from psionic fixtures if available
if [[ -f "$PSIONIC_DIR/psionic/fixtures/deepseek/engram-map.u32.gz" ]]; then
  gzip -dc "$PSIONIC_DIR/psionic/fixtures/deepseek/engram-map.u32.gz" > "$STAGE_DIR/engram-map.u32"
elif [[ -f "$PSIONIC_DIR/psionic/fixtures/deepseek/engram-map.u32" ]]; then
  cp "$PSIONIC_DIR/psionic/fixtures/deepseek/engram-map.u32" "$STAGE_DIR/engram-map.u32"
fi

TARBALL="$STAGE_DIR/psionic-ds41f-src.tar.gz"
if [[ -f "$STAGE_DIR/engram-map.u32" ]]; then
  COPYFILE_DISABLE=1 tar -czf "$TARBALL" -C "$STAGE_DIR" psionic build engram-map.u32
else
  COPYFILE_DISABLE=1 tar -czf "$TARBALL" -C "$STAGE_DIR" psionic build
fi
echo "[bootstrap] Packaged source bundle: $(ls -lh "$TARBALL" | awk '{print $5}')"

# 2. Discover worker-0 internal IP and actual worker count
if [[ "$PROFILE" == "v7x-4" ]]; then
  COORD_IP="$(timeout 30 gcloud compute instances describe "$SLICE_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --format='value(networkInterfaces[0].networkIP)')"
  ACTUAL_NODES="1"
else
  COORD_IP="$(timeout 30 gcloud compute tpus tpu-vm describe "$SLICE_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --format='value(networkEndpoints[0].ipAddress)')"
  ACTUAL_NODES="$(timeout 30 gcloud compute tpus tpu-vm describe "$SLICE_NAME" \
    --project="$PROJECT" --zone="$ZONE" \
    --format='value(networkEndpoints)' | tr ';' '\n' | grep -c 'ipAddress' || echo "$NUM_NODES")"
fi
if [[ -z "$COORD_IP" ]]; then
  echo "ERROR: Could not determine worker-0 internal IP for ${SLICE_NAME}." >&2
  exit 1
fi
echo "[bootstrap] Worker-0 internal IP: ${COORD_IP} (hosts=${ACTUAL_NODES})"

# 3. Upload source tarball to all workers
if [[ "$PROFILE" == "v7x-4" ]]; then
  timeout 180 gcloud compute scp "$TARBALL" "${SLICE_NAME}:/tmp/psionic-ds41f-src.tar.gz" \
    --project="$PROJECT" --zone="$ZONE" --quiet
else
  timeout 300 gcloud compute tpus tpu-vm scp "$TARBALL" "${SLICE_NAME}:/tmp/psionic-ds41f-src.tar.gz" \
    --project="$PROJECT" --zone="$ZONE" --worker=all --quiet
fi

# 4. Build remote install script (zero Python, installs coordinator on worker 0 and worker unit on 1..N-1)
COMMON_FLAGS_STR="$(printf '%q ' "${COMMON_FLAGS[@]}")"
REMOTE_SCRIPT="$STAGE_DIR/install-remote.sh"
cat > "$REMOTE_SCRIPT" <<EOF
#!/usr/bin/env bash
set -euo pipefail

OPT_DIR="/opt/openagents/ds41f"
sudo mkdir -p "\$OPT_DIR" /etc/openagents /var/log/openagents
sudo chown -R "\$(id -u):\$(id -g)" "\$OPT_DIR"
rm -rf "\$OPT_DIR/psionic" "\$OPT_DIR/build"
tar -xzf /tmp/psionic-ds41f-src.tar.gz -C "\$OPT_DIR"

# Ensure gcc/g++ are available (Ubuntu TPU VMs ship them or install in seconds)
if ! command -v g++ >/dev/null 2>&1 || ! command -v gcc >/dev/null 2>&1; then
  sudo apt-get update -qq && sudo apt-get install -y -qq build-essential
fi

echo "[remote] Compiling psionic-deepseek-tpu-serve on \$(hostname)..."
OUT_DIR="\$OPT_DIR/build/deepseek-tpu-serve" \
  bash "\$OPT_DIR/psionic/platform/deepseek-tpu-serve-build.sh"

# Discover libtpu.so cleanly (or fetch official zero-Python PJRT libtpu.so wheel if absent)
LIBTPU_PATH=""
for cand in /opt/openagents/ds41f/lib/libtpu.so /lib/libtpu.so /usr/lib/libtpu.so /usr/local/lib/libtpu.so /usr/local/lib/python3.*/dist-packages/libtpu/libtpu.so; do
  if [ -f "\$cand" ]; then
    LIBTPU_PATH="\$cand"
    break
  fi
done
if [ -z "\$LIBTPU_PATH" ]; then
  echo "[remote] libtpu.so absent; fetching official OpenXLA PJRT libtpu.so (zero-Python unzip)..."
  sudo mkdir -p /opt/openagents/ds41f/lib
  if ! command -v unzip >/dev/null 2>&1; then
    sudo apt-get update -qq && sudo apt-get install -y -qq unzip
  fi
  curl -fsSL "https://files.pythonhosted.org/packages/38/6a/1e46fc042dbcc1b1f3b65552886c40132f72905bfba69912910cca6e412e/libtpu-0.0.54-cp311-cp311-manylinux_2_31_x86_64.whl" -o /tmp/oa-libtpu.whl
  sudo unzip -o -j /tmp/oa-libtpu.whl 'libtpu/libtpu.so' -d /opt/openagents/ds41f/lib >/dev/null
  rm -f /tmp/oa-libtpu.whl
  LIBTPU_PATH="/opt/openagents/ds41f/lib/libtpu.so"
fi

# Determine TPU worker ID from GCE metadata (defaults to 0 on single-host VMs)
NODE_ID="\$(curl -sf -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/attributes/agent-worker-number 2>/dev/null || echo 0)"
if ! [[ "\$NODE_ID" =~ ^[0-9]+$ ]]; then
  NODE_ID="0"
fi
echo "[remote] host=\$(hostname) node_id=\${NODE_ID}/${ACTUAL_NODES} libtpu=\${LIBTPU_PATH:-auto}"

sudo tee /etc/openagents/ds41f.env >/dev/null <<ENVEOF
OA_TPU_DEEPSEEK_TOKEN=${AUTH_TOKEN}
OA_LIBTPU_PATH=\${LIBTPU_PATH}
ENVEOF
sudo chmod 600 /etc/openagents/ds41f.env

if [ -n "${L3_CACHE_DIR}" ]; then
  sudo mkdir -p "${L3_CACHE_DIR}"
  sudo chown "\$(id -u):\$(id -g)" "${L3_CACHE_DIR}"
fi

# Stop any prior instance cleanly
sudo systemctl stop psionic-deepseek-tpu-coordinator.service psionic-deepseek-tpu-worker.service 2>/dev/null || true

MULTI_ARGS=""
if [ "${ACTUAL_NODES}" -gt 1 ]; then
  MULTI_ARGS="--num-nodes ${ACTUAL_NODES} --node-id \${NODE_ID} --coord-host ${COORD_IP} --coord-port ${COORD_PORT}"
fi
ENGRAM_MAP_ARG=""
if [ -f "\$OPT_DIR/engram-map.u32" ]; then
  ENGRAM_MAP_ARG="--engram-map \$OPT_DIR/engram-map.u32"
fi

if [ "\$NODE_ID" = "0" ]; then
  UNIT="psionic-deepseek-tpu-coordinator.service"
  EXEC_CMD="\$OPT_DIR/build/deepseek-tpu-serve/psionic-deepseek-tpu-serve --serve --host ${BIND_HOST} --port ${SERVE_PORT} \${ENGRAM_MAP_ARG} ${COMMON_FLAGS_STR} \${MULTI_ARGS}"
else
  UNIT="psionic-deepseek-tpu-worker.service"
  EXEC_CMD="\$OPT_DIR/build/deepseek-tpu-serve/psionic-deepseek-tpu-serve --serve \${ENGRAM_MAP_ARG} ${COMMON_FLAGS_STR} \${MULTI_ARGS}"
fi

sudo mkdir -p "\$OPT_DIR/xla-cache"
sudo tee "/etc/systemd/system/\${UNIT}" >/dev/null <<UNITEOF
[Unit]
Description=Psionic DeepSeek-V4.1-Flash Cloud TPU Serve (\${UNIT})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/openagents/ds41f.env
ExecStartPre=-/bin/rm -f /tmp/libtpu_lockfile
ExecStart=\${EXEC_CMD}
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
LimitMEMLOCK=infinity
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNITEOF

sudo systemctl daemon-reload
if [ "${START_SERVICE}" = "1" ]; then
  sudo systemctl enable "\${UNIT}" >/dev/null 2>&1 || true
  sudo systemctl restart "\${UNIT}"
  echo "[remote] Started \${UNIT} on \$(hostname) (node_id=\${NODE_ID})"
else
  echo "[remote] Installed \${UNIT} on \$(hostname) (--no-start)"
fi

# Optional Caddy HTTPS reverse proxy on coordinator (worker 0) — zero apt/dpkg lock
if [ "\$NODE_ID" = "0" ] && [ -n "${DOMAIN}" ]; then
  if ! command -v caddy >/dev/null 2>&1; then
    curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=amd64" -o /tmp/oa-caddy
    chmod +x /tmp/oa-caddy
    sudo mv /tmp/oa-caddy /usr/local/bin/caddy
  fi
  sudo mkdir -p /etc/caddy
  sudo tee /etc/caddy/Caddyfile >/dev/null <<CADDYEOF
${DOMAIN} {
  reverse_proxy 127.0.0.1:${SERVE_PORT} {
    header_up Host 127.0.0.1:${SERVE_PORT}
    flush_interval -1
  }
}
CADDYEOF
  if [ ! -f /etc/systemd/system/caddy.service ] && [ ! -f /lib/systemd/system/caddy.service ]; then
    sudo tee /etc/systemd/system/caddy.service >/dev/null <<CADDYUNITEOF
[Unit]
Description=Caddy HTTPS Reverse Proxy
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile
Restart=always
RestartSec=2
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
CADDYUNITEOF
    sudo systemctl daemon-reload
  fi
  sudo systemctl enable caddy >/dev/null 2>&1 || true
  sudo systemctl restart caddy
  echo "[remote] Caddy TLS configured: https://${DOMAIN} -> 127.0.0.1:${SERVE_PORT}"
fi
EOF
chmod +x "$REMOTE_SCRIPT"

if [[ "$PROFILE" == "v7x-4" ]]; then
  timeout 120 gcloud compute scp "$REMOTE_SCRIPT" "${SLICE_NAME}:/tmp/install-ds41f.sh" \
    --project="$PROJECT" --zone="$ZONE" --quiet
  timeout 300 gcloud compute ssh "$SLICE_NAME" \
    --project="$PROJECT" --zone="$ZONE" --quiet \
    --command="bash /tmp/install-ds41f.sh"
else
  timeout 180 gcloud compute tpus tpu-vm scp "$REMOTE_SCRIPT" "${SLICE_NAME}:/tmp/install-ds41f.sh" \
    --project="$PROJECT" --zone="$ZONE" --worker=all --quiet
  timeout 300 gcloud compute tpus tpu-vm ssh "$SLICE_NAME" \
    --project="$PROJECT" --zone="$ZONE" --worker=all --quiet \
    --command="bash /tmp/install-ds41f.sh"
fi

echo ""
echo "[bootstrap] Deployment complete!"
echo "  OA_TPU_DEEPSEEK_TOKEN=${AUTH_TOKEN:0:8}... (len=${#AUTH_TOKEN})"
if [[ -n "$DOMAIN" ]]; then
  echo "  OA_TPU_DEEPSEEK_URL=https://${DOMAIN}"
else
  echo "  Verify via SSH tunnel or remote verify:"
  echo "    ${SCRIPT_DIR}/verify.sh --name ${SLICE_NAME} --zone ${ZONE} --project ${PROJECT} --profile ${PROFILE} --port ${SERVE_PORT}"
fi
