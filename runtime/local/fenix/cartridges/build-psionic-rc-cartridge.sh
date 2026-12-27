#!/usr/bin/env bash
# Firm reason: 5 (deterministic wasm32-wasi build script for Fenix Tier-1 PMW1 psionic-rc.wasm Plan 9 rc repo utility cartridge using zig cc).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_WASM="${1:-$SCRIPT_DIR/psionic-rc.wasm}"

if ! command -v zig >/dev/null 2>&1; then
  echo "ERROR: zig not found (install zig for wasm32-wasi cross-compilation)." >&2
  exit 1
fi

zig cc -target wasm32-wasi -Os -Wall -Wextra \
  "$SCRIPT_DIR/fenix-psionic-rc.c" -o "$OUT_WASM"

SHA="$(shasum -a 256 "$OUT_WASM" | awk '{print $1}')"
BYTES="$(wc -c < "$OUT_WASM" | tr -d ' ')"
echo "[fenix-wasi] Built $OUT_WASM ($BYTES bytes, sha256=$SHA)"
