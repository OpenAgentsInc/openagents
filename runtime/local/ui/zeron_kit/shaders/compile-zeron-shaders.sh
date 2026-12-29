#!/usr/bin/env bash
# Firm reason: 6 (Multi-target shader build driver invoking coax metal/spirv/wgsl + xcrun metallib for Zeron Coalesce GPU Component Library).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
REPO_DIR="$(cd "$SCRIPT_DIR/../../../../.." && pwd -P)"
COAX_BIN="${COAX:-$REPO_DIR/vendor/coax/coax/bin/coax}"
BINDINGS_FILE="$SCRIPT_DIR/bindings.txt"
OUT_DIR="${1:-$SCRIPT_DIR/build}"

if [[ ! -x "$COAX_BIN" ]]; then
  echo "ERROR: Coax compiler not found at $COAX_BIN" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

verify_spirv_magic() {
  local spv_path="$1"
  local magic_le
  magic_le="$(od -An -tx4 -N4 "$spv_path" | tr -d ' \n')"
  if [[ "$magic_le" != "07230203" ]]; then
    echo "ERROR: Invalid SPIR-V magic in $spv_path (got 0x$magic_le)" >&2
    exit 1
  fi
}

compile_one() {
  local name="$1"
  local vs="$2"
  local fs="$3"
  local src="$SCRIPT_DIR/${name}.coax"
  echo "==> Compiling ${name}.coax (${vs} / ${fs})"
  "$COAX_BIN" metal --vertex "$vs" --fragment "$fs" "$src" -o "$OUT_DIR/${name}.metal"
  "$COAX_BIN" spirv --vertex "$vs" --fragment "$fs" "$src" -o "$OUT_DIR/${name}.spv"
  verify_spirv_magic "$OUT_DIR/${name}.spv"
  "$COAX_BIN" wgsl --vertices "$vs" --fragments "$fs" --bindings "$BINDINGS_FILE" "$src" -o "$OUT_DIR/${name}.wgsl"
}

cd "$REPO_DIR"
compile_one "zeron_ui"    "zeron_ui_vs"    "zeron_ui_fs"
compile_one "zeron_glyph" "zeron_glyph_vs" "zeron_glyph_fs"

if [[ "$(uname -s)" == "Darwin" ]]; then
  if xcrun -sdk macosx -find metal >/dev/null 2>&1 && xcrun -sdk macosx -find metallib >/dev/null 2>&1; then
    for name in zeron_ui zeron_glyph; do
      xcrun -sdk macosx metal -O2 -fno-fast-math -c "$OUT_DIR/${name}.metal" -o "$OUT_DIR/${name}.air"
      xcrun -sdk macosx metallib "$OUT_DIR/${name}.air" -o "$OUT_DIR/${name}.metallib"
      echo "    [metallib] $OUT_DIR/${name}.metallib"
    done
  fi
fi
