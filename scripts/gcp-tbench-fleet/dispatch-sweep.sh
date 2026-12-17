#!/usr/bin/env bash
# Firm reason: 5 (End-to-end 51-way parallel GCP Terminal-Bench 4.1 sweep launcher: provision -> wait -> execute -> upload receipts -> teardown)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
TIER="${TB41_GCP_TIER:-tier-a}"
SPLIT="${TB41_SPLIT:-tb41_dev}"
K_TRIALS="${TB41_K:-1}"
TIMEOUT_SEC="${TB41_TIMEOUT_SEC:-420}"
RUN_TAG="${TB41_RUN_TAG:-$(date -u +%m%d%H%M)}"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
ZONE="${GCP_ZONE:-us-central1-a}"
ENDPOINTS="${TB41_INFERENCE_ENDPOINTS:-}"
DRY_RUN="${DRY_RUN:-0}"

EXP_ID="exp-$(date -u +%Y%m%d-%H%M)-${TIER}-${SPLIT}"
OUT_DIR="$HOME/.openagents/tbench/runs/$EXP_ID"
mkdir -p "$OUT_DIR"
FLEET_JSON="$OUT_DIR/fleet.json"

FLEET_ARGS=(--tier "$TIER" --split "$SPLIT" --k "$K_TRIALS" --run-tag "$RUN_TAG" --project "$PROJECT" --zone "$ZONE")
if [ -n "$ENDPOINTS" ]; then
  FLEET_ARGS+=(--inference-endpoints "$ENDPOINTS")
fi

echo "=== [1/4] Planning GCP Fleet ($TIER · $SPLIT · k=$K_TRIALS) ==="
node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" plan "${FLEET_ARGS[@]}" > "$OUT_DIR/plan.json"
node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" fleet-json "${FLEET_ARGS[@]}" --json-out "$FLEET_JSON" >/dev/null
cat "$OUT_DIR/plan.json" | head -n 40

SNAP_FLAG=()
if gcloud compute snapshots describe oa-tbench-v410-docker-snap --project="$PROJECT" >/dev/null 2>&1; then
  echo "[dispatch] Detected pre-baked Docker snapshot oa-tbench-v410-docker-snap (<2s T_setup enabled!)"
  SNAP_FLAG=(--docker-snapshot-exists)
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "=== [DRY RUN] Provision commands ==="
  node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" up "${FLEET_ARGS[@]}" "${SNAP_FLAG[@]}" --dry-run
  echo "=== [DRY RUN] Teardown commands ==="
  node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" down "${FLEET_ARGS[@]}" --dry-run
  exit 0
fi

cleanup() {
  echo "=== [5/5] Tearing down ephemeral GCP sandbox VMs ($RUN_TAG) ==="
  node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" down "${FLEET_ARGS[@]}" || true
}
trap cleanup EXIT

echo "=== [2/5] Provisioning sandbox workers ==="
node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" up "${FLEET_ARGS[@]}" "${SNAP_FLAG[@]}"

echo "=== [3/5] Waiting for worker readiness (/var/run/oa-tbench-worker.ready, 600s deadline) ==="
WORKER_IDS=($(node --input-type=module -e "import fs from 'node:fs'; const f = JSON.parse(fs.readFileSync('$FLEET_JSON','utf8')); console.log(f.workers.map(w => w.id).join(' '));"))
DEADLINE=$(( $(date +%s) + 600 ))
for wid in "${WORKER_IDS[@]}"; do
  while true; do
    STATE="$(gcloud compute ssh "$wid" --project="$PROJECT" --zone="$ZONE" --quiet --command="if [ -f /var/run/oa-tbench-worker.ready ]; then echo READY; elif [ -f /var/run/oa-tbench-worker.failed ]; then echo FAILED; else echo PENDING; fi" 2>/dev/null || echo PENDING)"
    if [ "$STATE" = "READY" ]; then
      echo "  [ready] $wid"
      break
    fi
    if [ "$STATE" = "FAILED" ]; then
      echo "error: worker $wid bootstrap failed:" >&2
      gcloud compute ssh "$wid" --project="$PROJECT" --zone="$ZONE" --quiet --command="tail -n 40 /var/log/oa-tbench-worker-startup.log" || true
      exit 1
    fi
    if [ "$(date +%s)" -ge "$DEADLINE" ]; then
      echo "error: timed out waiting for worker $wid readiness" >&2
      exit 1
    fi
    sleep 8
  done
done

echo "=== [4/5] Running distributed Psionic Code TB 4.1 sweep ($EXP_ID) ==="
export OA_TBENCH_AR_PREFIX="us-central1-docker.pkg.dev/${PROJECT}/openagents/tbench"
RUNNER_ARGS=(
  --split "$SPLIT"
  --mode eval
  --k "$K_TRIALS"
  --timeout-sec "$TIMEOUT_SEC"
  --workers-file "$FLEET_JSON"
  --exp-id "$EXP_ID"
  --hardware-tier "gcp-${TIER}"
  --json-out "$OUT_DIR/summary.json"
)
if [ -n "$ENDPOINTS" ]; then
  RUNNER_ARGS+=(--inference-endpoints "$ENDPOINTS")
fi

node --conditions=psionic-dev-tbench --experimental-strip-types "$REPO/evals/terminal-bench/run-psionic-code-tb41.mjs" "${RUNNER_ARGS[@]}"

if command -v gcloud >/dev/null 2>&1; then
  gcloud storage cp "$OUT_DIR/summary.json" "gs://openagents-bench-artifacts/agent-q/tbench/${EXP_ID}/summary.json" || true
fi
echo "Summary saved to $OUT_DIR/summary.json"
