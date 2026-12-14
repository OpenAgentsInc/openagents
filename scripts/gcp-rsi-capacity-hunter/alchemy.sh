#!/usr/bin/env bash
# Non-interactive wrapper for the OpenAgents GCP RSI Capacity Hunter Alchemy v2 stack.
#
# Usage:
#   scripts/gcp-rsi-capacity-hunter/alchemy.sh build-image [--tag <tag>]
#   scripts/gcp-rsi-capacity-hunter/alchemy.sh <plan|deploy|drift|destroy> [--stage <stage>] [extra alchemy args...]
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <build-image|plan|deploy|drift|destroy> [--stage <stage>] [extra args...]" >&2
  exit 2
fi

ACTION="$1"
shift

export CLOUDSDK_CONFIG="${CLOUDSDK_CONFIG:-$HOME/work/.secrets/gcloud-sa-config}"
export GOOGLE_PROJECT_ID="${GCP_PROJECT:-${GOOGLE_PROJECT_ID:-openagentsgemini}}"
export GCP_PROJECT="$GOOGLE_PROJECT_ID"
export GCP_REGION="${GCP_REGION:-us-central1}"
export GOOGLE_APPLICATION_CREDENTIALS="${GOOGLE_APPLICATION_CREDENTIALS:-$HOME/work/.secrets/gcp-mvp-automation.json}"

if [[ "$ACTION" == "build-image" ]]; then
  TAG="latest"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --tag) TAG="$2"; shift 2 ;;
      --tag=*) TAG="${1#--tag=}"; shift ;;
      *) echo "Unknown build-image arg: $1" >&2; exit 2 ;;
    esac
  done
  IMAGE="us-central1-docker.pkg.dev/${GCP_PROJECT}/cloud-run-source-deploy/oa-rsi-capacity-hunter:${TAG}"
  SA="${HUNTER_BUILD_SA_EMAIL:-oa-mvp-automation@${GCP_PROJECT}.iam.gserviceaccount.com}"
  BUILD_SA="projects/${GCP_PROJECT}/serviceAccounts/${SA}"
  echo "[alchemy:image] Building ${IMAGE} via Cloud Build..." >&2
  if gcloud builds submit --help 2>&1 | grep -q -- "--service-account"; then
    gcloud builds submit "$DIR" \
      --project="$GCP_PROJECT" \
      --region="$GCP_REGION" \
      --service-account="$BUILD_SA" \
      --gcs-log-dir="gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-logs" \
      --gcs-source-staging-dir="gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-source" \
      --tag="$IMAGE" \
      --quiet >&2
  else
    TMP_CB="$(mktemp /tmp/oa-hunter-cb.XXXXXX.yaml)"
    trap 'rm -f "$TMP_CB"' EXIT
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
      --project="$GCP_PROJECT" \
      --region="$GCP_REGION" \
      --config="$TMP_CB" \
      --gcs-source-staging-dir="gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/build-source" \
      --quiet >&2
  fi
  printf '%s\n' "$IMAGE"
  exit 0
fi

case "$ACTION" in
  plan|deploy|drift|destroy) ;;
  *)
    echo "Unsupported action: $ACTION (expected build-image|plan|deploy|drift|destroy)" >&2
    exit 2
    ;;
esac

if [[ ! -f "$GOOGLE_APPLICATION_CREDENTIALS" ]]; then
  echo "ERROR: Missing GCP service account key at $GOOGLE_APPLICATION_CREDENTIALS" >&2
  exit 1
fi

STAGE="dev"
EXTRA_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --stage)
      [[ $# -ge 2 ]] || { echo "ERROR: --stage requires a value" >&2; exit 2; }
      STAGE="$2"
      shift 2
      ;;
    --stage=*)
      STAGE="${1#--stage=}"
      shift
      ;;
    *)
      EXTRA_ARGS+=("$1")
      shift
      ;;
  esac
done

if [[ ! -x "$DIR/node_modules/.bin/alchemy" ]]; then
  pnpm --dir "$DIR" install --frozen-lockfile
fi

ALCHEMY_FLAGS=(--config alchemy.run.ts --stage "$STAGE")
if [[ "${OA_ALCHEMY_INTERACTIVE:-0}" != "1" ]]; then
  ALCHEMY_FLAGS+=(--no-input)
  if [[ "$ACTION" == "deploy" || "$ACTION" == "destroy" ]]; then
    ALCHEMY_FLAGS+=(--yes)
  fi
fi

cd "$DIR"
exec "$DIR/node_modules/.bin/alchemy" "$ACTION" "${ALCHEMY_FLAGS[@]}" ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}
