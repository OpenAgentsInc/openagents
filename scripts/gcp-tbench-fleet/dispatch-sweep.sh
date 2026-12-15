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

if [ "$DRY_RUN" = "1" ]; then
  echo "=== [DRY RUN] Provision commands ==="
  node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" up "${FLEET_ARGS[@]}" --dry-run
  echo "=== [DRY RUN] Teardown commands ==="
  node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" down "${FLEET_ARGS[@]}" --dry-run
  exit 0
fi

cleanup() {
  echo "=== [4/4] Tearing down ephemeral GCP sandbox VMs ($RUN_TAG) ==="
  node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" down "${FLEET_ARGS[@]}" || true
}
trap cleanup EXIT

echo "=== [2/4] Provisioning sandbox workers ==="
node --experimental-strip-types "$REPO/scripts/gcp-tbench-fleet/fleet.ts" up "${FLEET_ARGS[@]}"

echo "=== [3/4] Running distributed Agent Q TB 4.1 sweep ($EXP_ID) ==="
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

node --experimental-strip-types "$REPO/evals/terminal-bench/run-agent-q-tb41.mjs" "${RUNNER_ARGS[@]}"

if command -v gcloud >/dev/null 2>&1; then
  gcloud storage cp "$OUT_DIR/summary.json" "gs://openagents-bench-artifacts/agent-q/tbench/${EXP_ID}/summary.json" || true
fi
echo "Summary saved to $OUT_DIR/summary.json"
