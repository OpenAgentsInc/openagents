#!/usr/bin/env bash
# Firm reason: 5 (thin toolchain wrapper invoking coax c --freestanding, clang --target=wasm32, and wasm-opt)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
OUT_DIR="${1:-/tmp/re-coax-leaf-kernels}"
mkdir -p "$OUT_DIR"
source "$ROOT/vendor/coax/coax/web/toolchain.sh"
COAX_BIN="$ROOT/vendor/coax/coax/bin/coax"
WASM_OPT="${COAXIAL_WASM_OPT:-$(command -v wasm-opt)}"

build_one() {
  local name="$1" stack="$2" init_mem="$3"
  "$COAX_BIN" c "$ROOT/runtime/local/kernels/$name.coax" --release --freestanding --no-float --library --header "$OUT_DIR/$name.h" > "$OUT_DIR/$name.c"
  "$COAXIAL_CLANG" --target=wasm32 -std=c11 -ffreestanding -fno-builtin -nostdlib -Os -flto \
    -I"$OUT_DIR" -Wl,--no-entry -Wl,--initial-memory="$init_mem" -Wl,--export-memory -Wl,--export=__heap_base \
    -Wl,--gc-sections -Wl,--strip-all -Wl,-z,stack-size="$stack" \
    "$OUT_DIR/$name.c" "$ROOT/runtime/local/kernels/$name-face.c" -o "$OUT_DIR/$name.raw.wasm"
  "$WASM_OPT" "$OUT_DIR/$name.raw.wasm" -Oz -o "$OUT_DIR/$name.wasm"
  rm -f "$OUT_DIR/$name.raw.wasm"
  printf '%s: %s bytes  sha256=%s\n' "$name.wasm" "$(wc -c < "$OUT_DIR/$name.wasm" | tr -d ' ')" "$(shasum -a 256 < "$OUT_DIR/$name.wasm" | cut -c1-64)"
}

build_one gguf-header 65536 131072
build_one secret-scrub 65536 131072
build_one fuzzy-kernel 262144 524288
build_one explorer-conservation 65536 131072
