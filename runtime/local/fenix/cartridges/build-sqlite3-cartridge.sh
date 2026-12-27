#!/usr/bin/env bash
# Firm reason: 5 (reproducible wasm32-wasi build script compiling official public-domain SQLite3 C amalgamation into Fenix Tier-1 PMW1 sqlite3.wasm via zig cc).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_WASM="${1:-$SCRIPT_DIR/sqlite3.wasm}"
SQLITE_URL="${FENIX_SQLITE_AMALG_URL:-https://www.sqlite.org/2025/sqlite-amalgamation-3490100.zip}"
SQLITE_ZIP_SHA256="${FENIX_SQLITE_AMALG_SHA256:-47d59835762e60738b836b11b36619d6687f0000}"

if ! command -v zig >/dev/null 2>&1; then
  echo "ERROR: zig not found (install zig for wasm32-wasi cross-compilation)." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/fenix-sqlite3-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

if [ -n "${FENIX_SQLITE_AMALG_DIR:-}" ] && [ -f "$FENIX_SQLITE_AMALG_DIR/sqlite3.c" ]; then
  AMALG_DIR="$FENIX_SQLITE_AMALG_DIR"
else
  ZIP_FILE="$TMP_DIR/sqlite-amalgamation.zip"
  echo "[fenix-wasi] Fetching official SQLite3 amalgamation from $SQLITE_URL ..."
  curl -fsSL "$SQLITE_URL" -o "$ZIP_FILE"
  unzip -q "$ZIP_FILE" -d "$TMP_DIR"
  AMALG_DIR="$(find "$TMP_DIR" -maxdepth 2 -name sqlite3.c -exec dirname {} \; | head -n 1)"
  if [ -z "$AMALG_DIR" ]; then
    echo "ERROR: sqlite3.c not found inside downloaded archive" >&2
    exit 1
  fi
fi

zig cc -target wasm32-wasi -Os \
  -DSQLITE_THREADSAFE=0 \
  -DSQLITE_OMIT_LOAD_EXTENSION=1 \
  -DSQLITE_OMIT_DEPRECATED=1 \
  -DSQLITE_OMIT_WAL=1 \
  -DSQLITE_TEMP_STORE=3 \
  -DSQLITE_DEFAULT_MEMSTATUS=0 \
  -DSQLITE_DQS=0 \
  -DSQLITE_OS_UNIX=1 \
  -D_WASI_EMULATED_MMAN \
  -I"$AMALG_DIR" \
  "$AMALG_DIR/sqlite3.c" \
  "$SCRIPT_DIR/fenix-sqlite3-cli.c" \
  -o "$OUT_WASM"

SHA="$(shasum -a 256 "$OUT_WASM" | awk '{print $1}')"
BYTES="$(wc -c < "$OUT_WASM" | tr -d ' ')"
echo "[fenix-wasi] Built $OUT_WASM ($BYTES bytes, sha256=$SHA)"
