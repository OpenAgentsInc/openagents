#!/usr/bin/env bash
# Bundles `apps/web/src/server/voiceGatewayMain.ts` into a self-contained Node 24
# ESM artifact and deploys the stateful HTTP + RFC 6455 WebSocket Voice Cluster
# Gateway (`oa-voice`) to GCP Cloud Run (`us-central1`).
set -euo pipefail

if [[ -z "${CLOUDSDK_CONFIG:-}" && -d "${HOME:-}/work/.secrets/gcloud-sa-config" ]]; then
  export CLOUDSDK_CONFIG="${HOME}/work/.secrets/gcloud-sa-config"
fi

PROJECT="${OA_GCP_PROJECT:-openagentsgemini}"
REGION="${OA_GCP_REGION:-us-central1}"
SERVICE="${OA_VOICE_SERVICE:-oa-voice}"
BUILD_SA="projects/${PROJECT}/serviceAccounts/oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com"

VOICE_ZONE="${OA_VOICE_ZONE:-us-east5-a}"
VOICE_STT_URL="${OA_VOICE_STT_URL:-https://stt.8-231-45-72.sslip.io/v1/transcribe}"
VOICE_LLM_URL="${OA_VOICE_LLM_URL:-https://8-231-45-72.sslip.io/v1/chat/completions}"
VOICE_TTS_URL="${OA_VOICE_TTS_URL:-https://tts.8-231-45-72.sslip.io/v1/speak}"
VOICE_TTS_WS_URL="${OA_VOICE_TTS_WS_URL:-wss://tts.8-231-45-72.sslip.io/v1/ws/speak}"
VOICE_GATEWAY_PUBLIC_URL="${OA_VOICE_GATEWAY_URL:-https://oa-voice-ezxz4mgdsq-uc.a.run.app}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB_DIR="${REPO_ROOT}/apps/web"
GIT_SHA="$(git -C "${REPO_ROOT}" rev-parse --short=10 HEAD)"
TS="$(date -u +%Y%m%d-%H%M%S)"
IMAGE_URI="us-central1-docker.pkg.dev/${PROJECT}/cloud-run-source-deploy/${SERVICE}:${GIT_SHA}-${TS}"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oa-voice-build.XXXXXX")"
trap 'rm -rf "${STAGE_DIR}"' EXIT

echo "[1/4] Bundling standalone voiceGatewayMain.ts -> voice-gateway.mjs..."
node --input-type=module - "${WEB_DIR}" "${STAGE_DIR}" <<'MJS'
import path from "node:path";
import { createRequire } from "node:module";

const webDir = process.argv[2];
const stageDir = process.argv[3];
const req = createRequire(path.join(webDir, "package.json"));
const { build } = req("vite");

await build({
  root: webDir,
  configFile: false,
  logLevel: "warn",
  build: {
    ssr: path.join(webDir, "src/server/voiceGatewayMain.ts"),
    outDir: stageDir,
    emptyOutDir: false,
    target: "node24",
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: [/^node:/],
      output: {
        entryFileNames: "voice-gateway.mjs",
        format: "es",
        codeSplitting: false
      }
    }
  },
  ssr: {
    noExternal: true
  }
});
MJS

ls -lh "${STAGE_DIR}/voice-gateway.mjs"

cat > "${STAGE_DIR}/Dockerfile" <<'DOCKER'
FROM node:24-trixie-slim
WORKDIR /app
COPY voice-gateway.mjs /app/voice-gateway.mjs
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080
CMD ["node", "/app/voice-gateway.mjs"]
DOCKER

echo "[2/4] Submitting container build ${IMAGE_URI}..."
gcloud builds submit "${STAGE_DIR}" \
  --project="${PROJECT}" \
  --region="${REGION}" \
  --tag="${IMAGE_URI}" \
  --service-account="${BUILD_SA}" \
  --default-buckets-behavior=regional-user-owned-bucket \
  --quiet

echo "[3/4] Deploying Cloud Run service ${SERVICE} (${REGION})..."
gcloud run deploy "${SERVICE}" \
  --project="${PROJECT}" \
  --region="${REGION}" \
  --image="${IMAGE_URI}" \
  --allow-unauthenticated \
  --session-affinity \
  --min-instances=1 \
  --max-instances=4 \
  --concurrency=32 \
  --cpu=1 \
  --memory=512Mi \
  --timeout=3600 \
  --set-env-vars="OA_AUTH_MODE=required,OA_VOICE_ZONE=${VOICE_ZONE},OA_VOICE_STT_URL=${VOICE_STT_URL},OA_VOICE_LLM_URL=${VOICE_LLM_URL},OA_VOICE_TTS_URL=${VOICE_TTS_URL},OA_VOICE_TTS_WS_URL=${VOICE_TTS_WS_URL},OA_VOICE_GATEWAY_URL=${VOICE_GATEWAY_PUBLIC_URL},OA_VOICE_WS_URL=${VOICE_GATEWAY_PUBLIC_URL/https:\/\//wss:\/\/}/ws/voice,OA_VOICE_WS_CEILING=32,OA_VOICE_BATCH_WAIT_MS=15,OA_VOICE_MAX_BATCH=8" \
  --set-secrets="OA_VOICE_LLM_TOKEN=oa-confidential-qwen4-token:latest,OA_PSIONIC_SALT_SECRET=oa-psionic-salt-secret:latest,OA_SESSION_SECRET=one-production-session-signing-secret:latest,OA_API_TOKENS=oa-voice-prod-control-token:latest" \
  --quiet

echo "[4/4] Verifying live ${VOICE_GATEWAY_PUBLIC_URL}/health and /api/voice/cluster/health..."
curl -fsS "${VOICE_GATEWAY_PUBLIC_URL}/health" && echo ""
curl -fsS "${VOICE_GATEWAY_PUBLIC_URL}/api/voice/cluster/health" && echo ""
