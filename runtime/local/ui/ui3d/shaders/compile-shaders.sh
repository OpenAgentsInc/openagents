#!/usr/bin/env bash
# Firm reason: 6 (Multi-target build & verification driver invoking coax test/metal/spirv/wgsl + xcrun metallib for Coalesce Tier-3 HUD shaders).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
REPO_DIR="$(cd "$SCRIPT_DIR/../../../../.." && pwd -P)"
COAX_BIN="${COAX:-$REPO_DIR/vendor/coax/coax/bin/coax}"
BINDINGS_FILE="$SCRIPT_DIR/bindings.txt"
OUT_DIR="${1:-$SCRIPT_DIR/build}"

if [[ ! -x "$COAX_BIN" ]]; then
  echo "ERROR: Coax compiler not found at $COAX_BIN (run ./vendor/coax/coax/build.sh first)." >&2
  exit 1
fi

if [[ ! -f "$BINDINGS_FILE" ]]; then
  echo "ERROR: WGSL bindings file not found at $BINDINGS_FILE." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

verify_spirv_magic() {
  local spv_path="$1"
  local magic_le
  magic_le="$(od -An -tx4 -N4 "$spv_path" | tr -d ' \n')"
  if [[ "$magic_le" != "07230203" ]]; then
    echo "ERROR: Invalid SPIR-V magic in $spv_path (got 0x$magic_le, expected 0x07230203)." >&2
    exit 1
  fi
  echo "    [spv] verified magic 0x$magic_le ($(wc -c < "$spv_path" | tr -d ' ') B)"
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
  if [[ ! -s "$OUT_DIR/${name}.wgsl" ]]; then
    echo "ERROR: Empty WGSL output at $OUT_DIR/${name}.wgsl." >&2
    exit 1
  fi
  echo "    [wgsl] emitted $(wc -c < "$OUT_DIR/${name}.wgsl" | tr -d ' ') B"
}

cd "$REPO_DIR"

compile_one "hud_backdrop" "hud_backdrop_vs" "hud_backdrop_fs"
compile_one "hud_slab"     "hud_slab_vs"     "hud_slab_fs"
compile_one "hud_glyph"    "hud_glyph_vs"    "hud_glyph_fs"
compile_one "hud_stroke"   "hud_stroke_vs"   "hud_stroke_fs"
compile_one "hud_tri"      "hud_tri_vs"      "hud_tri_fs"
compile_one "hud_image"    "hud_image_vs"    "hud_image_fs"
compile_one "hud_frost"    "hud_frost_vs"    "hud_frost_fs"

if [[ "$(uname -s)" == "Darwin" ]]; then
  if xcrun -sdk macosx -find metal >/dev/null 2>&1 && xcrun -sdk macosx -find metallib >/dev/null 2>&1; then
    echo "==> Compiling Metal MSL -> .air -> .metallib (macOS)"
    for name in hud_backdrop hud_slab hud_glyph hud_stroke hud_tri hud_image hud_frost; do
      xcrun -sdk macosx metal -O2 -fno-fast-math -c "$OUT_DIR/${name}.metal" -o "$OUT_DIR/${name}.air"
      echo "    [air] compiled ${name}.air ($(wc -c < "$OUT_DIR/${name}.air" | tr -d ' ') B)"
      xcrun -sdk macosx metallib "$OUT_DIR/${name}.air" -o "$OUT_DIR/${name}.metallib"
      echo "    [metallib] linked ${name}.metallib ($(wc -c < "$OUT_DIR/${name}.metallib" | tr -d ' ') B)"
    done
  else
    echo "WARNING: xcrun metal/metallib not installed; skipped .air/.metallib compilation." >&2
  fi
fi

echo "==> All 7 Coax Desktop HUD shaders compiled across Metal, SPIR-V, and WGSL in $OUT_DIR"
