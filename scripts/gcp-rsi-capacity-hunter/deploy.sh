#!/usr/bin/env bash
# DEPRECATED (#14679): Imperative gcloud deploy script replaced by declarative Alchemy v2 stack (`alchemy.run.ts`).
#
# Use `alchemy.sh` instead so Cloud Run Job (`oa-rsi-capacity-hunter`), Cloud Scheduler
# (`oa-rsi-capacity-hunter-15m`), Secret Manager bindings, and GCS state (`gs://oa-alchemy-state-openagentsgemini/rsi-capacity-hunter`)
# remain drift-free with zero duplicate cron schedules:
#
#   IMAGE="$(scripts/gcp-rsi-capacity-hunter/alchemy.sh build-image)"
#   HUNTER_IMAGE="$IMAGE" scripts/gcp-rsi-capacity-hunter/alchemy.sh deploy --stage prod
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"

echo "[DEPRECATED] scripts/gcp-rsi-capacity-hunter/deploy.sh is retired in favor of Alchemy v2 (#14679)." >&2
echo "[DEPRECATED] Delegating to scripts/gcp-rsi-capacity-hunter/alchemy.sh (build-image + deploy --stage ${STAGE:-prod})." >&2

STAGE="${STAGE:-prod}"
IMAGE="$("$DIR/alchemy.sh" build-image)"
HUNTER_IMAGE="$IMAGE" exec "$DIR/alchemy.sh" deploy --stage "$STAGE" "$@"
