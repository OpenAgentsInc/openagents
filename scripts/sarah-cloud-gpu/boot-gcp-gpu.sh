#!/usr/bin/env bash
# Boot and provision a GCP NVIDIA GPU VM running Cloud Psionic Sarah behind Caddy HTTPS + Secret Manager Bearer Auth.
# Usage:
#   scripts/sarah-cloud-gpu/boot-gcp-gpu.sh [h100|g4|l4] [vm-name]
set -euo pipefail

PROFILE="${1:-h100}"
VM_NAME="${2:-sarah-cloud-gpu-1}"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
BUCKET="${SARAH_GCS_BUCKET:-openagentsgemini-psionic-ergo-us}"
SA="${SARAH_VM_SA:-oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com}"
DIR="$(cd "$(dirname "$0")" && pwd)"

case "$PROFILE" in
  h100)
    ZONE="${GCP_ZONE:-us-central1-a}"
    MACHINE="a3-highgpu-1g"
    PROV_ARGS="--provisioning-model=FLEX_START --max-run-duration=24h --instance-termination-action=DELETE --request-valid-for-duration=10m"
    DISK_TYPE="pd-balanced"
    ;;
  g4)
    ZONE="${GCP_ZONE:-us-west3-a}"
    MACHINE="g4-standard-48"
    PROV_ARGS="--provisioning-model=STANDARD"
    DISK_TYPE="hyperdisk-balanced"
    ;;
  l4)
    ZONE="${GCP_ZONE:-us-central1-a}"
    MACHINE="g2-standard-24"
    PROV_ARGS="--provisioning-model=STANDARD"
    DISK_TYPE="pd-balanced"
    ;;
  *)
    echo "Unknown profile: $PROFILE (expected h100|g4|l4)" >&2
    exit 2
    ;;
esac

echo "[1/3] Uploading cloud-server.ts + package.json to gs://${BUCKET}/sarah-cloud-gpu/..."
gcloud storage cp "$DIR/cloud-server.ts" "$DIR/package.json" "gs://${BUCKET}/sarah-cloud-gpu/" --quiet

STARTUP_SCRIPT="$(mktemp)"
trap 'rm -f "$STARTUP_SCRIPT"' EXIT
cat > "$STARTUP_SCRIPT" <<'BOOTEOF'
#!/usr/bin/env bash
set -euxo pipefail
exec > /var/log/sarah-cloud-boot.log 2>&1

export DEBIAN_FRONTEND=noninteractive
mkdir -p /opt/sarah/{bin,models,app}
cd /opt/sarah

echo "[boot 1/6] Installing Node 22, Caddy, build tools, cmake..."
apt-get update -qq
apt-get install -y -qq curl jq git ca-certificates gnupg build-essential cmake libcurl4-openssl-dev nvidia-cuda-toolkit
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -d. -f1)" != "v22" ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy
fi

echo "[boot 2/6] Building CUDA llama-server + whisper-server for this GPU..."
export PATH="/usr/local/cuda/bin:$PATH"
if [[ ! -x /opt/sarah/bin/llama-server ]]; then
  git clone --depth=1 https://github.com/ggml-org/llama.cpp /tmp/llama.cpp
  cmake -S /tmp/llama.cpp -B /tmp/llama.cpp/build -DGGML_CUDA=ON -DLLAMA_CURL=OFF -DCMAKE_BUILD_TYPE=Release
  cmake --build /tmp/llama.cpp/build --target llama-server -j "$(nproc)"
  cp /tmp/llama.cpp/build/bin/llama-server /opt/sarah/bin/
  cp /tmp/llama.cpp/build/bin/lib*.so* /opt/sarah/bin/ 2>/dev/null || true
  rm -rf /tmp/llama.cpp
fi

if [[ ! -x /opt/sarah/bin/whisper-server ]]; then
  git clone --depth=1 https://github.com/ggml-org/whisper.cpp /tmp/whisper.cpp
  cmake -S /tmp/whisper.cpp -B /tmp/whisper.cpp/build -DGGML_CUDA=ON -DCMAKE_BUILD_TYPE=Release
  cmake --build /tmp/whisper.cpp/build --target whisper-server -j "$(nproc)"
  cp /tmp/whisper.cpp/build/bin/whisper-server /opt/sarah/bin/
  cp /tmp/whisper.cpp/build/bin/lib*.so* /opt/sarah/bin/ 2>/dev/null || true
  rm -rf /tmp/whisper.cpp
fi

echo "[boot 3/6] Downloading open weights (Qwen3-30B-A3B Q4_K_M + Orpheus-3B Q8_0 + SNAC + Whisper turbo) over GCP 10Gbps NIC..."
cd /opt/sarah/models
[[ -f Qwen3-30B-A3B-Instruct-2507-Q4_K_M.gguf ]] || \
  curl -fL --retry 3 -o Qwen3-30B-A3B-Instruct-2507-Q4_K_M.gguf \
  "https://huggingface.co/unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF/resolve/main/Qwen3-30B-A3B-Instruct-2507-Q4_K_M.gguf"

[[ -f Orpheus-3b-FT-Q8_0.gguf ]] || \
  curl -fL --retry 3 -o Orpheus-3b-FT-Q8_0.gguf \
  "https://huggingface.co/isaiahbjork/orpheus-3b-0.1-ft-Q8_0-GGUF/resolve/main/Orpheus-3b-FT-Q8_0.gguf"

[[ -f snac_24khz.onnx ]] || \
  curl -fL --retry 3 -o snac_24khz.onnx \
  "https://huggingface.co/onnx-community/snac_24khz-ONNX/resolve/main/onnx/decoder_model.onnx"

[[ -f ggml-large-v3-turbo-q5_0.bin ]] || \
  curl -fL --retry 3 -o ggml-large-v3-turbo-q5_0.bin \
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin"

echo "[boot 4/6] Staging cloud-server.ts + npm deps..."
cd /opt/sarah/app
gcloud storage cp gs://openagentsgemini-psionic-ergo-us/sarah-cloud-gpu/cloud-server.ts gs://openagentsgemini-psionic-ergo-us/sarah-cloud-gpu/package.json ./
npm install --omit=dev --no-audit --no-fund

TOKEN="$(gcloud secrets versions access latest --secret=sarah-cloud-gpu-token --project=openagentsgemini)"
cat > /opt/sarah/sarah.env <<ENVEOF
SARAH_CLOUD_GPU_TOKEN=${TOKEN}
SARAH_CLOUD_HOST=127.0.0.1
SARAH_CLOUD_PORT=5181
SARAH_BRAIN_URL=http://127.0.0.1:8091
SARAH_ORPHEUS_URL=http://127.0.0.1:8092
SARAH_STT_URL=http://127.0.0.1:18090
SARAH_SNAC_ONNX=/opt/sarah/models/snac_24khz.onnx
SARAH_BRAIN_MODEL=qwen3-30b-a3b-cloud
SARAH_DEFAULT_VOICE=kokoro:af_sarah*0.60+af_kore*0.40
LD_LIBRARY_PATH=/opt/sarah/bin:/usr/local/cuda/lib64
ENVEOF
chmod 600 /opt/sarah/sarah.env

echo "[boot 5/6] Configuring systemd services (brain, orpheus, stt, sarah-cloud)..."
cat > /etc/systemd/system/sarah-brain.service <<'UNIT'
[Unit]
Description=Sarah Cloud Brain (Qwen3-30B-A3B CUDA)
After=network-online.target
[Service]
Environment=LD_LIBRARY_PATH=/opt/sarah/bin:/usr/local/cuda/lib64
ExecStart=/opt/sarah/bin/llama-server --model /opt/sarah/models/Qwen3-30B-A3B-Instruct-2507-Q4_K_M.gguf --host 127.0.0.1 --port 8091 -ngl 99 -c 16384 --jinja --parallel 4
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/sarah-orpheus.service <<'UNIT'
[Unit]
Description=Sarah Cloud Orpheus-3B CUDA
After=network-online.target
[Service]
Environment=LD_LIBRARY_PATH=/opt/sarah/bin:/usr/local/cuda/lib64
ExecStart=/opt/sarah/bin/llama-server --model /opt/sarah/models/Orpheus-3b-FT-Q8_0.gguf --host 127.0.0.1 --port 8092 -ngl 99 -c 4096 --parallel 2
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/sarah-stt.service <<'UNIT'
[Unit]
Description=Sarah Cloud Whisper Large-v3-Turbo CUDA STT
After=network-online.target
[Service]
Environment=LD_LIBRARY_PATH=/opt/sarah/bin:/usr/local/cuda/lib64
ExecStart=/opt/sarah/bin/whisper-server --model /opt/sarah/models/ggml-large-v3-turbo-q5_0.bin --host 127.0.0.1 --port 18090
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/sarah-cloud-api.service <<'UNIT'
[Unit]
Description=Sarah Cloud Voice Gateway
After=network-online.target sarah-brain.service sarah-stt.service
[Service]
WorkingDirectory=/opt/sarah/app
EnvironmentFile=/opt/sarah/sarah.env
ExecStart=/usr/bin/node --experimental-strip-types /opt/sarah/app/cloud-server.ts
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now sarah-brain sarah-orpheus sarah-stt sarah-cloud-api

echo "[boot 6/6] Configuring Caddy automatic HTTPS on sslip.io..."
EXT_IP="$(curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)"
DOMAIN="${EXT_IP//./-}.sslip.io"
cat > /etc/caddy/Caddyfile <<CADDYEOF
${DOMAIN} {
  reverse_proxy 127.0.0.1:5181
}
CADDYEOF
systemctl reload caddy || systemctl restart caddy
echo "SARAH_CLOUD_GPU_READY https://${DOMAIN}"
BOOTEOF

echo "[2/3] Booting ${VM_NAME} (${MACHINE} in ${ZONE})..."
# shellcheck disable=SC2086
gcloud beta compute instances create "$VM_NAME" \
  --project="$PROJECT" \
  --zone="$ZONE" \
  --machine-type="$MACHINE" \
  --maintenance-policy=TERMINATE \
  --no-restart-on-failure \
  $PROV_ARGS \
  --boot-disk-size=200GB \
  --boot-disk-type="$DISK_TYPE" \
  --image-project=ubuntu-os-accelerator-images \
  --image-family=ubuntu-accelerator-2404-amd64-with-nvidia-580 \
  --service-account="$SA" \
  --scopes=cloud-platform \
  --tags=sarah-cloud-gpu \
  --labels="managed-by=oa-sarah-cloud,profile=${PROFILE}" \
  --metadata-from-file="startup-script=${STARTUP_SCRIPT}"

EXT_IP="$(gcloud compute instances describe "$VM_NAME" --project="$PROJECT" --zone="$ZONE" --format='get(networkInterfaces[0].accessConfigs[0].natIP)')"
DOMAIN="${EXT_IP//./-}.sslip.io"
echo "[3/3] ${VM_NAME} is RUNNING! External IP: ${EXT_IP} | HTTPS endpoint (ready once boot completes ~3-5m): https://${DOMAIN}"
