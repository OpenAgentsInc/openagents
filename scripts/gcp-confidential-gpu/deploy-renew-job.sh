#!/usr/bin/env bash
# Deploy OpenAgents Confidential GPU Day-5.5 FLEX_START Renewal & Multi-Zone Self-Healing Controller
# as a Cloud Run Job (oa-conf-gpu-renew) + 6-hour Cloud Scheduler cron (oa-conf-gpu-renew-6h).
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
REGION="${GCP_REGION:-us-central1}"
JOB_NAME="${RENEW_JOB_NAME:-oa-conf-gpu-renew}"
SCHEDULER_NAME="${RENEW_SCHEDULER_NAME:-oa-conf-gpu-renew-6h}"
SA="${RENEW_SA:-oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com}"
BUILD_SA="${RENEW_BUILD_SA:-projects/${PROJECT}/serviceAccounts/${SA}}"
IMAGE="us-central1-docker.pkg.dev/${PROJECT}/cloud-run-source-deploy/${JOB_NAME}:latest"

echo "[1/3] Building container image ${IMAGE} via Cloud Build..."
TMP_CB="$(mktemp /tmp/oa-conf-renew-cb.XXXXXX.yaml)"
cat > "$TMP_CB" <<CBEOF
steps:
  - name: gcr.io/cloud-builders/docker
    args: ["build", "-f", "Dockerfile.renew", "-t", "${IMAGE}", "."]
images:
  - "${IMAGE}"
serviceAccount: "${BUILD_SA}"
logsBucket: "gs://openagentsgemini-psionic-ergo-us/conf-gpu-renew/build-logs"
options:
  logging: GCS_ONLY
CBEOF

gcloud builds submit "$DIR" \
  --project="$PROJECT" \
  --region="$REGION" \
  --config="$TMP_CB" \
  --gcs-source-staging-dir="gs://openagentsgemini-psionic-ergo-us/conf-gpu-renew/build-source" \
  --quiet
rm -f "$TMP_CB"

echo "[2/3] Deploying Cloud Run Job ${JOB_NAME} (${REGION})..."
if gcloud run jobs describe "$JOB_NAME" --project="$PROJECT" --region="$REGION" >/dev/null 2>&1; then
  ACTION="update"
else
  ACTION="create"
fi

gcloud run jobs "$ACTION" "$JOB_NAME" \
  --project="$PROJECT" \
  --region="$REGION" \
  --image="$IMAGE" \
  --service-account="$SA" \
  --tasks=1 \
  --max-retries=0 \
  --task-timeout=25m \
  --memory=1Gi \
  --cpu=1 \
  --set-env-vars="GCP_PROJECT=${PROJECT},RENEW_AT_HOURS=132,MIN_ACTIVE_REPLICAS=2,MAX_MANAGED_REPLICAS=3,MODEL_VARIANT=q4km-v15,HTTPS_TOKEN_SECRET=oa-confidential-qwen4-token"

echo "[3/3] Scheduling ${SCHEDULER_NAME} every 6 hours (America/Chicago)..."
JOB_URI="https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT}/jobs/${JOB_NAME}:run"
if gcloud scheduler jobs describe "$SCHEDULER_NAME" --project="$PROJECT" --location="$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http "$SCHEDULER_NAME" \
    --project="$PROJECT" \
    --location="$REGION" \
    --schedule="0 */6 * * *" \
    --time-zone="America/Chicago" \
    --uri="$JOB_URI" \
    --http-method=POST \
    --oauth-service-account-email="$SA"
else
  gcloud scheduler jobs create http "$SCHEDULER_NAME" \
    --project="$PROJECT" \
    --location="$REGION" \
    --schedule="0 */6 * * *" \
    --time-zone="America/Chicago" \
    --uri="$JOB_URI" \
    --http-method=POST \
    --oauth-service-account-email="$SA"
fi

echo "[done] ${JOB_NAME} + ${SCHEDULER_NAME} deployed."
