#!/usr/bin/env bash
# Firm reason: 5 (thin RSI-as-a-Service JSON wrapper over canonical Agent Q TB 4.1 Canary-8 batch runner)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MODE="${TB41_CANARY_MODE:-eval}"
TIMEOUT_SEC="${TB41_CANARY_TIMEOUT_SEC:-420}"
EXTRA_ARGS=()

if [ -n "${TB41_WORKERS_FILE:-}" ]; then
  EXTRA_ARGS+=(--workers-file "$TB41_WORKERS_FILE")
fi
if [ -n "${TB41_INFERENCE_ENDPOINTS:-}" ]; then
  EXTRA_ARGS+=(--inference-endpoints "$TB41_INFERENCE_ENDPOINTS")
fi
if [ "${TB41_SKIP_COMMIT_CHECK:-0}" = "1" ]; then
  EXTRA_ARGS+=(--skip-commit-check)
fi

exec node --experimental-strip-types "$REPO/evals/terminal-bench/run-agent-q-tb41.mjs" \
  --split tb41_dev_canary8 \
  --mode "$MODE" \
  --timeout-sec "$TIMEOUT_SEC" \
  --json \
  "${EXTRA_ARGS[@]}" \
  "$@"
