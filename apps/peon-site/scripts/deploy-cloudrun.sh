#!/usr/bin/env bash
# Builds `apps/peon-site` (client assets, peon-core.wasm, demo OARP1 pack, and standalone
# Node 24 ESM Coalesce/Effuse server) and deploys directly to GCP Cloud Run (`peon-site`).
set -euo pipefail

if [[ -z "${CLOUDSDK_CONFIG:-}" && -d "${HOME:-}/work/.secrets/gcloud-sa-config" ]]; then
  export CLOUDSDK_CONFIG="${HOME}/work/.secrets/gcloud-sa-config"
fi

PROJECT="${OA_GCP_PROJECT:-openagentsgemini}"
REGION="${OA_GCP_REGION:-us-central1}"
SERVICE="${OA_PEON_SERVICE:-peon-site}"
BUILD_SA="projects/${PROJECT}/serviceAccounts/oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com"
PUBLIC_URL="${OA_PEON_URL:-https://peon.openagents.com}"

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SITE_DIR="${REPO_ROOT}/apps/peon-site"
GIT_SHA="$(git -C "${REPO_ROOT}" rev-parse --short=10 HEAD)"
TS="$(date -u +%Y%m%d-%H%M%S)"
IMAGE_URI="us-central1-docker.pkg.dev/${PROJECT}/cloud-run-source-deploy/${SERVICE}:${GIT_SHA}-${TS}"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/peon-site-cloudrun.XXXXXX")"
trap 'rm -rf "${STAGE_DIR}"' EXIT

echo "[1/4] Building apps/peon-site static bundle + demo pack..."
pnpm --dir "${SITE_DIR}" build
node "${REPO_ROOT}/scripts/check-peon-size-guard.mjs"

echo "[2/4] Bundling standalone Node 24 ESM Cloud Run server -> peon-server.mjs..."
node --input-type=module - "${SITE_DIR}" "${STAGE_DIR}" <<'MJS'
import path from "node:path";
import { createRequire } from "node:module";

const siteDir = process.argv[2];
const stageDir = process.argv[3];
const req = createRequire(path.join(siteDir, "package.json"));
const { build } = req("vite");

await build({
  root: siteDir,
  configFile: false,
  logLevel: "warn",
  build: {
    ssr: path.join(siteDir, "scripts/cloudrunMain.ts"),
    outDir: stageDir,
    emptyOutDir: false,
    target: "node24",
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: [/^node:/],
      output: {
        entryFileNames: "peon-server.mjs",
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

cp -R "${SITE_DIR}/dist" "${STAGE_DIR}/dist"
ls -lh "${STAGE_DIR}/peon-server.mjs"

cat > "${STAGE_DIR}/Dockerfile" <<'DOCKER'
FROM node:24-trixie-slim
WORKDIR /app
COPY peon-server.mjs /app/peon-server.mjs
COPY dist /app/dist
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
ENV PEON_SITE_ROOT=/app
EXPOSE 8080
CMD ["node", "/app/peon-server.mjs"]
DOCKER

echo "[3/4] Submitting container build ${IMAGE_URI}..."
gcloud builds submit "${STAGE_DIR}" \
  --project="${PROJECT}" \
  --region="${REGION}" \
  --tag="${IMAGE_URI}" \
  --service-account="${BUILD_SA}" \
  --default-buckets-behavior=regional-user-owned-bucket \
  --quiet

echo "[4/4] Deploying Cloud Run service ${SERVICE} (${REGION})..."
DEPLOY_ARGS=(
  run deploy "${SERVICE}"
  --project="${PROJECT}"
  --region="${REGION}"
  --image="${IMAGE_URI}"
  --allow-unauthenticated
  --min-instances=0
  --max-instances=6
  --concurrency=80
  --cpu=1
  --memory=512Mi
  --timeout=120
  --set-env-vars="APP_URL=${PUBLIC_URL},PEON_SITE_ROOT=/app,COALESCE_ASSET_VERSION=${GIT_SHA}"
  --quiet
)

if [[ -n "${OA_PEON_API_KEY_SECRET:-}" ]]; then
  DEPLOY_ARGS+=(--set-secrets="OPENAGENTS_API_KEY=${OA_PEON_API_KEY_SECRET}:latest")
fi

gcloud "${DEPLOY_ARGS[@]}"

RUN_URL="$(gcloud run services describe "${SERVICE}" --project="${PROJECT}" --region="${REGION}" --format='value(status.url)')"
echo "[peon-site] Deployed Cloud Run URL: ${RUN_URL}"
curl -fsS "${RUN_URL}/up" && echo ""
curl -fsS "${RUN_URL}/api/peon/models/manifest.json" | head -c 260 && echo ""
