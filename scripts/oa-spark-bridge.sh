#!/usr/bin/env bash
# Cross-platform launcher for the Node/Effect Breez Spark settlement bridge (#14552).
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
exec node --experimental-strip-types --no-warnings "$repo/packages/wallet/bin/oa-spark-bridge.ts" "$@"
