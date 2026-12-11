#!/usr/bin/env bash
# Deploy OpenAgents GCP RSI Flex-Start Capacity Hunter as a Cloud Run Job + 15-minute Cloud Scheduler cron.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
REGION="${GCP_REGION:-us-central1}"
JOB_NAME="${HUNTER_JOB_NAME:-oa-rsi-capacity-hunter}"
SCHEDULER_NAME="${HUNTER_SCHEDULER_NAME:-oa-rsi-capacity-hunter-15m}"
SA="${HUNTER_SA:-oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com}"
BUILD_SA="${HUNTER_BUILD_SA:-projects/${PROJECT}/serviceAccounts/${SA}}"
IMAGE="us-central1-docker.pkg.dev/${PROJECT}/cloud-run-source-deploy/${JOB_NAME}:latest"
NOTIFY_EMAIL="${HUNTER_NOTIFY_EMAIL:-chris@openagents.com}"
MAX_MONTHLY_USD="${MAX_MONTHLY_USD:-300}"
MAX_ACTIVE_VMS="${MAX_ACTIVE_VMS:-1}"

echo "[1/3] Building container image ${IMAGE} via Cloud Build..."
if gcloud builds submit --help 2>&1 | grep -q -- "--service-account"; then
  gcloud builds submit "$DIR" \
    --project="$PROJECT" \
    --region="$REGION" \
    --service-account="$BUILD_SA" \
    --gcs-log-dir="gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-logs" \
    --gcs-source-staging-dir="gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-source" \
    --tag="$IMAGE" \
    --quiet
else
  TMP_CB="$(mktemp /tmp/oa-hunter-cb.XXXXXX.yaml)"
  cat > "$TMP_CB" <<CBEOF
steps:
  - name: gcr.io/cloud-builders/docker
    args: ["build", "-t", "${IMAGE}", "."]
images:
  - "${IMAGE}"
serviceAccount: "${BUILD_SA}"
logsBucket: "gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-logs"
options:
  logging: GCS_ONLY
CBEOF
  gcloud builds submit "$DIR" \
    --project="$PROJECT" \
    --region="$REGION" \
    --config="$TMP_CB" \
    --gcs-source-staging-dir="gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-source" \
    --quiet
  rm -f "$TMP_CB"
fi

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
  --task-timeout=3m \
  --memory=512Mi \
  --cpu=1 \
  --set-env-vars="GCP_PROJECT=${PROJECT},HUNTER_GCS_BUCKET=openagentsgemini-psionic-ergo-us,HUNTER_GCS_PREFIX=rsi-capacity-hunter,HUNTER_VM_SERVICE_ACCOUNT=${SA},HUNTER_NOTIFY_EMAIL=${NOTIFY_EMAIL},MAX_ACTIVE_VMS=${MAX_ACTIVE_VMS},MAX_MONTHLY_USD=${MAX_MONTHLY_USD},PROFILE_COOLDOWN_HOURS=12,HUNTER_ENABLED=true" \
  --set-secrets="RESEND_API_KEY=openagents-resend-api-key:latest"

echo "[3/3] Scheduling ${SCHEDULER_NAME} every 15 minutes (America/Chicago)..."
JOB_URI="https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT}/jobs/${JOB_NAME}:run"
if gcloud scheduler jobs describe "$SCHEDULER_NAME" --project="$PROJECT" --location="$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http "$SCHEDULER_NAME" \
    --project="$PROJECT" \
    --location="$REGION" \
    --schedule="*/15 * * * *" \
    --time-zone="America/Chicago" \
    --uri="$JOB_URI" \
    --http-method=POST \
    --oauth-service-account-email="$SA"
else
  gcloud scheduler jobs create http "$SCHEDULER_NAME" \
    --project="$PROJECT" \
    --location="$REGION" \
    --schedule="*/15 * * * *" \
    --time-zone="America/Chicago" \
    --uri="$JOB_URI" \
    --http-method=POST \
    --oauth-service-account-email="$SA"
fi

echo "Deployed ${JOB_NAME} + ${SCHEDULER_NAME}."
echo "Run live once: gcloud run jobs execute ${JOB_NAME} --project=${PROJECT} --region=${REGION} --wait"
