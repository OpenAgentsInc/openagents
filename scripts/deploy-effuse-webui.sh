#!/usr/bin/env bash
# Builds and deploys the standalone Darklit v2 Effuse Workspace (`apps/effuse-webui`)
# as a persistent Node 24 HTTP + RFC 6455 WebSocket + LiveQuery container on GCP Cloud Run.
set -euo pipefail

if [[ -z "${CLOUDSDK_CONFIG:-}" && -d "${HOME:-}/work/.secrets/gcloud-sa-config" ]]; then
  export CLOUDSDK_CONFIG="${HOME}/work/.secrets/gcloud-sa-config"
fi

PROJECT="${OA_GCP_PROJECT:-openagentsgemini}"
REGION="${OA_GCP_REGION:-us-central1}"
SERVICE="${EFFUSE_WEBUI_SERVICE:-effuse-webui}"
BUILD_SA="projects/${PROJECT}/serviceAccounts/oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="${REPO_ROOT}/apps/effuse-webui"
GIT_SHA="$(git -C "${REPO_ROOT}" rev-parse --short=10 HEAD)"
TS="$(date -u +%Y%m%d-%H%M%S)"
IMAGE_URI="us-central1-docker.pkg.dev/${PROJECT}/cloud-run-source-deploy/${SERVICE}:${GIT_SHA}-${TS}"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/effuse-webui-build.XXXXXX")"
trap 'rm -rf "${STAGE_DIR}"' EXIT

echo "[1/5] Building Effuse Workspace client assets (Vite)..."
pnpm --dir "${APP_DIR}" build
cp -R "${APP_DIR}/dist" "${STAGE_DIR}/dist"

echo "[2/5] Bundling standalone Node 24 server (serverEntry.ts -> effuse-webui.mjs)..."
node --input-type=module - "${APP_DIR}" "${STAGE_DIR}" <<'MJS'
import path from "node:path";
import { createRequire } from "node:module";

const appDir = process.argv[2];
const stageDir = process.argv[3];
const req = createRequire(path.join(appDir, "package.json"));
const { build } = req("vite");

await build({
  root: appDir,
  configFile: false,
  logLevel: "warn",
  build: {
    ssr: path.join(appDir, "scripts/serverEntry.ts"),
    outDir: stageDir,
    emptyOutDir: false,
    target: "node24",
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: [/^node:/],
      output: {
        entryFileNames: "effuse-webui.mjs",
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

ls -lh "${STAGE_DIR}/effuse-webui.mjs"

cat > "${STAGE_DIR}/Dockerfile" <<'DOCKER'
FROM node:24-trixie-slim
WORKDIR /app
COPY effuse-webui.mjs /app/effuse-webui.mjs
COPY dist /app/dist
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
ENV EFFUSE_WEBUI_DIST_DIR=/app/dist
ENV EFFUSE_WEBUI_DB_PATH=/tmp/effuse-webui.sqlite
EXPOSE 8080
CMD ["node", "/app/effuse-webui.mjs"]
DOCKER

echo "[3/5] Submitting container build ${IMAGE_URI}..."
gcloud builds submit "${STAGE_DIR}" \
  --project="${PROJECT}" \
  --region="${REGION}" \
  --tag="${IMAGE_URI}" \
  --service-account="${BUILD_SA}" \
  --default-buckets-behavior=regional-user-owned-bucket \
  --quiet

APP_KEY_VAL="${EFFUSE_WEBUI_APP_KEY:-base64:$(openssl rand -base64 32)}"

echo "[4/5] Deploying Cloud Run service ${SERVICE} (${REGION})..."
gcloud run deploy "${SERVICE}" \
  --project="${PROJECT}" \
  --region="${REGION}" \
  --image="${IMAGE_URI}" \
  --allow-unauthenticated \
  --session-affinity \
  --min-instances=1 \
  --max-instances=1 \
  --concurrency=80 \
  --cpu=1 \
  --memory=512Mi \
  --timeout=3600 \
  --set-env-vars="NODE_ENV=production,EFFUSE_WEBUI_DIST_DIR=/app/dist,EFFUSE_WEBUI_DB_PATH=/tmp/effuse-webui.sqlite,EFFUSE_ASSET_VERSION=effuse-webui-${GIT_SHA},APP_KEY=${APP_KEY_VAL}" \
  --quiet

LIVE_URL="$(gcloud run services describe "${SERVICE}" --project="${PROJECT}" --region="${REGION}" --format='value(status.url)')"
echo "[5/5] Verifying live ${LIVE_URL}/up..."
curl -fsS "${LIVE_URL}/up" && echo ""
echo "DEPLOYED_URL=${LIVE_URL}"
